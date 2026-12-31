import {
  MAX_COMPANIONS_PER_ROOM,
  MAX_ROOM_PARTICIPANTS,
  PAIRING_TTL_MS,
  PROTOCOL_VERSION,
  ROOM_TTL_MS,
  TICKET_TTL_MS,
  isValidFragmentSecret,
  isValidTicket,
  parseClientSignalingMessage,
  sanitizeNickname,
  type CompanionPairResponse,
  type CompanionRedeemResponse,
  type CreateRoomResponse,
  type ExchangeSessionResponse,
  type KnockRoomResponse,
  type KnockStatusResponse,
  type PeerInfo,
  type PeerRole,
  type ReconnectSessionResponse,
  type RoomMode,
  type ServerErrorMessage,
  type ServerSignalingMessage,
  type SignalingErrorCode,
  type ClientTurnFallbackRequestMessage,
  type TurnDeniedCode,
} from '@platform-lounge/protocol';
import type { ReserveResult } from '../budget/BudgetDurableObject.js';
import {
  TurnProviderError,
  createTurnProvider,
  type TurnCredentials,
  type TurnEnv,
} from '../turn/provider.js';
import {
  constantTimeEqual,
  generatePeerId,
  generateSecretToken,
  sha256Hex,
} from './crypto.js';

export interface RoomMeta {
  readonly mode?: 'study' | 'hangout' | 'call';
  readonly locked?: boolean;
  readonly roomCode: string;
  readonly inviteHash: string;
  readonly hostId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** Relay fallback is allowed only in Auto, which is also the default. */
  readonly networkMode?: 'auto' | 'direct-only';
}

export interface RoomEnv extends TurnEnv {
  readonly BUDGET?: DurableObjectNamespace;
}

/** When a pair last received credentials. The credentials themselves are never stored. */
interface TurnGrantRecord {
  readonly issuedAt: number;
  readonly expiresAt: number;
}

interface TicketRecord {
  readonly peerId: string;
  readonly role: PeerRole;
  readonly nickname: string;
  readonly roomCode: string;
  readonly sessionId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly consumed: boolean;
  readonly ownerPeerId?: string;
  readonly pairGen?: number;
}

interface SessionRecord {
  readonly peerId: string;
  readonly role: 'host' | 'participant';
  readonly nickname: string;
  readonly roomCode: string;
  readonly sessionId: string;
  readonly sessionTokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

interface PairingTokenRecord {
  readonly roomCode: string;
  readonly ownerPeerId: string;
  readonly ownerNickname: string;
  readonly pairGen: number;
  readonly tokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly redeemed: boolean;
}

interface CompanionRoomState {
  readonly nextPairGen: number;
  readonly revokedUpToGen: number;
  readonly active: {
    readonly companionPeerId: string;
    readonly ownerPeerId: string;
    readonly pairGen: number;
  } | null;
}

export type SocketAttachment =
  | {
      readonly authenticated: false;
      readonly roomCode: string;
      readonly connectedAt: number;
    }
  | {
      readonly authenticated: true;
      readonly peerId: string;
      readonly presenting?: boolean;
      readonly role: PeerRole;
      readonly nickname: string;
      readonly roomCode: string;
      readonly sessionId: string;
      readonly connectedAt: number;
      readonly ownerPeerId?: string;
      readonly pairGen?: number;
    };

type AuthenticatedAttachment = Extract<SocketAttachment, { authenticated: true }>;

type PairAuthorization =
  | { ok: true; target: { ws: WebSocket; attachment: AuthenticatedAttachment } }
  | { ok: false; code: SignalingErrorCode; message: string };

interface RateLimitState {
  windowStart: number;
  count: number;
}

interface KnockRecord {
  readonly knockId: string;
  readonly roomCode: string;
  readonly displayName: string;
  readonly tokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly status: 'pending' | 'approved' | 'denied';
  readonly approvedSession?: {
    readonly peerId: string;
    readonly nickname: string;
    readonly mode: RoomMode;
    readonly locked: boolean;
    readonly expiresAt: number;
    readonly wsTicket: string;
    readonly sessionToken: string;
  };
}

const META_KEY = 'room:meta';
const COMPANION_STATE_KEY = 'companion:state';
const TICKET_PREFIX = 'ticket:';
const SESSION_PREFIX = 'session:';
const PAIR_PREFIX = 'pair:';
const KNOCK_PREFIX = 'knock:';
const KNOCK_TTL_MS = 2 * 60 * 1000;
const MAX_PENDING_KNOCKS = 5;
const KNOCK_BURST_WINDOW_MS = 10_000;
const KNOCK_BURST_MAX = 8;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MESSAGES = 60;
export const BUDGET_OBJECT_NAME = 'global-budget';
const TURN_GRANT_PREFIX = 'turn-grant:';
const TURN_COALESCE_MS = 10_000;
// Clients renew at 80% of the TTL. Allow a little clock skew, but not early draining.
const RENEWAL_OPENS_AT = 0.7;

const TURN_DENIED_MESSAGES: Record<TurnDeniedCode, string> = {
  unauthorized: 'This relay request is not allowed for that device.',
  direct_only: 'This room allows direct connections only.',
  turn_disabled: 'Relay connections are switched off right now.',
  turn_unavailable: 'Relay connections are not available on this server.',
  budget_exhausted: 'The relay allowance for this month is used up.',
  budget_restricted: 'Relay capacity is reserved for links that already use it.',
  meter_unavailable: 'Relay usage could not be checked, so no relay was started.',
  rate_limited: 'Too many relay attempts. Wait a few minutes before trying again.',
  renewal_not_eligible: 'This relay cannot be renewed yet.',
  duplicate_request: 'This relay request was already handled.',
  provider_error: 'The relay service did not respond.',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function sendJson(ws: WebSocket, payload: ServerSignalingMessage): void {
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore sends to closing sockets; close handler cleans up roster.
  }
}

function sendError(ws: WebSocket, code: SignalingErrorCode, message: string): void {
  const frame: ServerErrorMessage = {
    v: PROTOCOL_VERSION,
    type: 'error',
    code,
    message,
  };
  sendJson(ws, frame);
}

function readAttachment(ws: WebSocket): SocketAttachment | null {
  try {
    const raw = ws.deserializeAttachment() as SocketAttachment | null | undefined;
    if (!raw || typeof raw !== 'object' || typeof raw.authenticated !== 'boolean') {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

/**
 * SQLite-backed Durable Object managing Phase 1–3B WebSocket signaling for a single room.
 *
 * Uses the WebSocket Hibernation API exclusively:
 * - Accepts sockets via `this.ctx.acceptWebSocket(server)`
 * - Persists compact participant/companion metadata via `ws.serializeAttachment(...)`
 * - Reconstructs the active student roster from `this.ctx.getWebSockets()` + `ws.deserializeAttachment()`
 * - Enforces strict owner-only signaling boundary for paired phone companions (at most 1 per room)
 * - Auto-responds to `"ping"` with `"pong"` without waking hibernated instances
 * - Uses zero `setInterval` or periodic JS timers
 */
export class RoomDurableObject {
  private readonly ctx: DurableObjectState;
  private readonly doInstanceId: string;
  private readonly rateLimits = new WeakMap<WebSocket, RateLimitState>();
  private readonly supersededSockets = new WeakSet<WebSocket>();
  private readonly activePeers = new Map<string, PeerInfo>();
  private readonly turnInFlight = new Set<string>();
  private knockBurstTimestamps: number[] = [];
  private readonly env: RoomEnv;

  constructor(ctx: DurableObjectState, env: RoomEnv = {}) {
    this.ctx = ctx;
    this.env = env;
    this.doInstanceId = generateSecretToken(6);

    if (
      typeof WebSocketRequestResponsePair !== 'undefined' &&
      typeof this.ctx.setWebSocketAutoResponse === 'function'
    ) {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }

    // Reconstruct active student roster from accepted hibernated sockets on wake.
    this.rebuildRosterFromSockets();
  }

  public getInstanceId(): string {
    return this.doInstanceId;
  }

  public getRosterSnapshot(): PeerInfo[] {
    this.rebuildRosterFromSockets();
    return Array.from(this.activePeers.values()).sort((a, b) => a.connectedAt - b.connectedAt);
  }

  private rebuildRosterFromSockets(): void {
    this.activePeers.clear();
    for (const ws of this.ctx.getWebSockets()) {
      if (this.supersededSockets.has(ws)) continue;
      const attachment = readAttachment(ws);
      if (attachment?.authenticated && attachment.role !== 'companion') {
        this.activePeers.set(attachment.peerId, {
          peerId: attachment.peerId,
          role: attachment.role,
          nickname: attachment.nickname,
          connectedAt: attachment.connectedAt,
        });
      }
    }
  }

  private getAuthenticatedSockets(): Array<{
    ws: WebSocket;
    attachment: Extract<SocketAttachment, { authenticated: true }>;
  }> {
    const result: Array<{
      ws: WebSocket;
      attachment: Extract<SocketAttachment, { authenticated: true }>;
    }> = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (this.supersededSockets.has(ws)) continue;
      const attachment = readAttachment(ws);
      if (attachment?.authenticated) {
        result.push({ ws, attachment });
      }
    }
    return result;
  }

  private getStudentSockets() {
    return this.getAuthenticatedSockets().filter(({ attachment }) => attachment.role !== 'companion');
  }

  private getCompanionSockets() {
    return this.getAuthenticatedSockets().filter(({ attachment }) => attachment.role === 'companion');
  }

  private async getCompanionState(): Promise<CompanionRoomState> {
    const stored = await this.ctx.storage.get<CompanionRoomState>(COMPANION_STATE_KEY);
    return (
      stored ?? {
        nextPairGen: 1,
        revokedUpToGen: 0,
        active: null,
      }
    );
  }

  private async broadcastPresence(roomCode: string) {
    const meta = await this.ctx.storage.get<RoomMeta>(META_KEY);
    const mode = meta?.mode ?? 'study';
    const locked = Boolean(meta?.locked);
    // Only students appear in room presence — companions are private to their owner.
    const students = this.getStudentSockets();
    const peers: PeerInfo[] = students
      .map(({ attachment }) => ({
        peerId: attachment.peerId,
        role: attachment.role as 'host' | 'participant',
        nickname: attachment.nickname,
        connectedAt: attachment.connectedAt,
      }))
      .sort((a, b) => a.connectedAt - b.connectedAt);

    this.activePeers.clear();
    for (const peer of peers) {
      this.activePeers.set(peer.peerId, peer);
    }

    const frame: ServerSignalingMessage = {
      v: PROTOCOL_VERSION,
      type: 'presence',
      mode,
      locked,
      presenter: students.find((p) => p.attachment.presenting)?.attachment.peerId ?? null,
      roomCode,
      peers,
    };

    for (const { ws } of students) {
      sendJson(ws, frame);
    }
  }

  private broadcastPeerLeft(roomCode: string, peerId: string, exclude?: WebSocket): void {
    const frame: ServerSignalingMessage = {
      v: PROTOCOL_VERSION,
      type: 'peer-left',
      roomCode,
      peerId,
    };
    for (const { ws } of this.getStudentSockets()) {
      if (ws !== exclude) {
        sendJson(ws, frame);
      }
    }
  }

  private checkRateLimit(ws: WebSocket, now: number): boolean {
    const state = this.rateLimits.get(ws);
    if (!state || now - state.windowStart >= RATE_LIMIT_WINDOW_MS) {
      this.rateLimits.set(ws, { windowStart: now, count: 1 });
      return true;
    }
    state.count += 1;
    return state.count <= RATE_LIMIT_MAX_MESSAGES;
  }

  private async expireRoomIfNeeded(now: number): Promise<RoomMeta | null> {
    const meta = (await this.ctx.storage.get<RoomMeta>(META_KEY)) ?? null;
    if (!meta) {
      return null;
    }
    if (now >= meta.expiresAt) {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(4001, 'Room expired');
        } catch {
          // Ignore already-closed sockets.
        }
      }
      this.activePeers.clear();
      await this.ctx.storage.deleteAll();
      return null;
    }
    return meta;
  }

  private async issueSessionAndTicket(params: {
    peerId: string;
    role: 'host' | 'participant';
    nickname: string;
    roomCode: string;
    roomExpiresAt: number;
    now: number;
    existingSessionId?: string;
  }): Promise<{ wsTicket: string; sessionToken?: string }> {
    const sessionId = params.existingSessionId ?? generateSecretToken(12);
    const wsTicket = generateSecretToken(24);
    const ticketHash = await sha256Hex(wsTicket);

    const ticketRecord: TicketRecord = {
      peerId: params.peerId,
      role: params.role,
      nickname: params.nickname,
      roomCode: params.roomCode,
      sessionId,
      createdAt: params.now,
      expiresAt: Math.min(params.now + TICKET_TTL_MS, params.roomExpiresAt),
      consumed: false,
    };

    await this.ctx.storage.put(`${TICKET_PREFIX}${ticketHash}`, ticketRecord);

    if (params.existingSessionId) {
      return { wsTicket };
    }

    const sessionToken = generateSecretToken(24);
    const sessionHash = await sha256Hex(sessionToken);
    const sessionRecord: SessionRecord = {
      peerId: params.peerId,
      role: params.role,
      nickname: params.nickname,
      roomCode: params.roomCode,
      sessionId,
      sessionTokenHash: sessionHash,
      createdAt: params.now,
      expiresAt: params.roomExpiresAt,
    };
    await this.ctx.storage.put(`${SESSION_PREFIX}${sessionHash}`, sessionRecord);

    return { wsTicket, sessionToken };
  }

  private async revokeActiveCompanion(
    roomCode: string,
    targetPairGen: number,
    reason: string
  ): Promise<void> {
    const state = await this.getCompanionState();
    const active = state.active;
    const nextState: CompanionRoomState = {
      nextPairGen: Math.max(state.nextPairGen, targetPairGen + 1),
      revokedUpToGen: Math.max(state.revokedUpToGen, targetPairGen),
      active: active && active.pairGen <= targetPairGen ? null : active,
    };
    await this.ctx.storage.put(COMPANION_STATE_KEY, nextState);

    const revokeMsg: ServerSignalingMessage = {
      v: PROTOCOL_VERSION,
      type: 'companion-revoked',
      roomCode,
      pairGen: targetPairGen,
      reason,
    };

    const ownerPeerId = active?.ownerPeerId;
    for (const { ws, attachment } of this.getAuthenticatedSockets()) {
      if (attachment.role === 'companion' && (attachment.pairGen ?? 0) <= targetPairGen) {
        sendJson(ws, revokeMsg);
        this.supersededSockets.add(ws);
        ws.serializeAttachment({
          authenticated: false,
          roomCode,
          connectedAt: attachment.connectedAt,
        });
        try {
          ws.close(4010, 'Companion revoked');
        } catch {
          // Ignore close errors.
        }
      } else if (ownerPeerId && attachment.peerId === ownerPeerId) {
        sendJson(ws, revokeMsg);
      }
    }
  }

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();

    if (request.method === 'POST' && url.pathname === '/internal/create') {
      return this.handleCreate(request, now);
    }

    if (request.method === 'GET' && url.pathname === '/internal/mode') {
      const meta = await this.ctx.storage.get<RoomMeta>(META_KEY);
      return jsonResponse({ mode: meta && meta.expiresAt > now ? meta.mode ?? 'study' : null }, 200);
    }
    if (request.method === 'POST' && url.pathname === '/internal/session') {
      return this.handleExchangeSession(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/reconnect') {
      return this.handleReconnect(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/knock') {
      return this.handleKnock(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/knock/status') {
      return this.handleKnockStatus(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/companion/pair') {
      return this.handleCompanionPair(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/companion/redeem') {
      return this.handleCompanionRedeem(request, now);
    }

    if (request.method === 'GET' && url.pathname === '/internal/ws') {
      return this.handleWebSocketUpgrade(request, now);
    }

    return jsonResponse({ error: 'not_found' }, 404);
  }

  private async handleCreate(request: Request, now: number): Promise<Response> {
    let body: { roomCode?: unknown; nickname?: unknown; mode?: unknown };
    try {
      body = (await request.json()) as { roomCode?: unknown; nickname?: unknown; mode?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    const roomCode = typeof body.roomCode === 'string' ? body.roomCode.toUpperCase() : '';
    if (!roomCode) {
      return jsonResponse({ error: 'invalid_room_code' }, 400);
    }

    const existing = await this.expireRoomIfNeeded(now);
    if (existing) {
      return jsonResponse({ error: 'room_already_exists' }, 409);
    }

    const nickname = sanitizeNickname(body.nickname, 'Host');
    const inviteSecret = generateSecretToken(24); // 192 bits >= 128-bit requirement
    const inviteHash = await sha256Hex(inviteSecret);
    const hostId = generatePeerId();
    const expiresAt = now + ROOM_TTL_MS;

    if (
      body.mode !== undefined &&
      body.mode !== 'study' &&
      body.mode !== 'hangout' &&
      body.mode !== 'call'
    ) {
      return jsonResponse({ error: 'invalid_mode' }, 400);
    }
    const meta: RoomMeta = {
      mode: body.mode ?? 'study',
      roomCode,
      inviteHash,
      hostId,
      createdAt: now,
      expiresAt,
    };

    await this.ctx.storage.put(META_KEY, meta);

    const { wsTicket, sessionToken } = await this.issueSessionAndTicket({
      peerId: hostId,
      role: 'host',
      nickname,
      roomCode,
      roomExpiresAt: expiresAt,
      now,
    });

    const response: CreateRoomResponse = {
      mode: meta.mode ?? 'study',
      roomCode,
      inviteSecret,
      expiresAt,
      peerId: hostId,
      role: 'host',
      nickname,
      wsTicket,
      sessionToken: sessionToken ?? '',
    };

    return jsonResponse(response, 201);
  }

  private async handleExchangeSession(request: Request, now: number): Promise<Response> {
    const meta = await this.expireRoomIfNeeded(now);
    if (!meta) {
      return jsonResponse({ error: 'room_not_found_or_expired' }, 404);
    }

    let body: { inviteSecret?: unknown; nickname?: unknown };
    try {
      body = (await request.json()) as { inviteSecret?: unknown; nickname?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    if (typeof body.inviteSecret !== 'string' || !isValidFragmentSecret(body.inviteSecret)) {
      return jsonResponse({ error: 'invalid_invite' }, 403);
    }

    const candidateHash = await sha256Hex(body.inviteSecret);
    if (!constantTimeEqual(candidateHash, meta.inviteHash)) {
      return jsonResponse({ error: 'invalid_invite' }, 403);
    }

    if (meta.locked) {
      return jsonResponse({ error: 'room_locked' }, 403);
    }

    const activeCount = this.getStudentSockets().length;
    if (activeCount >= MAX_ROOM_PARTICIPANTS) {
      return jsonResponse({ error: 'room_full' }, 409);
    }

    const peerId = generatePeerId();
    const nickname = sanitizeNickname(body.nickname, 'Guest');
    const { wsTicket, sessionToken } = await this.issueSessionAndTicket({
      peerId,
      role: 'participant',
      nickname,
      roomCode: meta.roomCode,
      roomExpiresAt: meta.expiresAt,
      now,
    });

    const response: ExchangeSessionResponse = {
      mode: meta.mode ?? 'study',
      roomCode: meta.roomCode,
      expiresAt: meta.expiresAt,
      peerId,
      role: 'participant',
      nickname,
      wsTicket,
      sessionToken: sessionToken ?? '',
    };

    return jsonResponse(response, 200);
  }

  private async handleReconnect(request: Request, now: number): Promise<Response> {
    const meta = await this.expireRoomIfNeeded(now);
    if (!meta) {
      return jsonResponse({ error: 'room_not_found_or_expired' }, 404);
    }

    let body: { sessionToken?: unknown };
    try {
      body = (await request.json()) as { sessionToken?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    // Require the 192-bit cryptographic reconnect secret (never accept plain peerId/sessionId).
    if (!isValidTicket(body.sessionToken) || body.sessionToken.length < 24) {
      return jsonResponse({ error: 'invalid_session' }, 403);
    }

    const sessionHash = await sha256Hex(body.sessionToken);
    const record = await this.ctx.storage.get<SessionRecord>(`${SESSION_PREFIX}${sessionHash}`);
    if (
      !record ||
      !constantTimeEqual(sessionHash, record.sessionTokenHash) ||
      record.roomCode !== meta.roomCode ||
      now >= record.expiresAt
    ) {
      return jsonResponse({ error: 'invalid_session' }, 403);
    }

    const otherActiveCount = this.getStudentSockets().filter(
      ({ attachment }) => attachment.peerId !== record.peerId
    ).length;
    if (otherActiveCount >= MAX_ROOM_PARTICIPANTS) {
      return jsonResponse({ error: 'room_full' }, 409);
    }

    const { wsTicket } = await this.issueSessionAndTicket({
      peerId: record.peerId,
      role: record.role,
      nickname: record.nickname,
      roomCode: record.roomCode,
      roomExpiresAt: meta.expiresAt,
      now,
      existingSessionId: record.sessionId,
    });

    const response: ReconnectSessionResponse = {
      mode: meta.mode ?? 'study',
      roomCode: record.roomCode,
      expiresAt: meta.expiresAt,
      peerId: record.peerId,
      role: record.role,
      nickname: record.nickname,
      wsTicket,
    };

    return jsonResponse(response, 200);
  }

  private async handleKnock(request: Request, now: number): Promise<Response> {
    const rawMeta = (await this.ctx.storage.get<RoomMeta>(META_KEY)) ?? null;
    if (!rawMeta) {
      return jsonResponse({ error: 'room_not_found' }, 404);
    }
    if (now >= rawMeta.expiresAt) {
      await this.expireRoomIfNeeded(now);
      return jsonResponse({ error: 'room_expired' }, 410);
    }

    if (rawMeta.locked) {
      return jsonResponse({ error: 'room_locked' }, 403);
    }

    const activeCount = this.getStudentSockets().length;
    if (activeCount >= MAX_ROOM_PARTICIPANTS) {
      return jsonResponse({ error: 'room_full' }, 409);
    }

    // Burst cooldown check
    this.knockBurstTimestamps = this.knockBurstTimestamps.filter(
      (ts) => now - ts < KNOCK_BURST_WINDOW_MS
    );
    if (this.knockBurstTimestamps.length >= KNOCK_BURST_MAX) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }

    // Prune expired knocks & enforce concurrent pending knock cap
    const storedKnocks = await this.ctx.storage.list<KnockRecord>({ prefix: KNOCK_PREFIX });
    const expiredKeys: string[] = [];
    let pendingCount = 0;
    for (const [key, rec] of storedKnocks.entries()) {
      if (now >= rec.expiresAt) {
        expiredKeys.push(key);
      } else if (rec.status === 'pending') {
        pendingCount += 1;
      }
    }
    if (expiredKeys.length > 0) {
      await this.ctx.storage.delete(expiredKeys);
    }
    if (pendingCount >= MAX_PENDING_KNOCKS) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }

    let body: { displayName?: unknown };
    try {
      body = (await request.json()) as { displayName?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    const displayName = sanitizeNickname(body.displayName, 'Guest');
    const knockId = generatePeerId();
    const knockToken = generateSecretToken(24); // 192 bits entropy
    const tokenHash = await sha256Hex(knockToken);
    const expiresAt = Math.min(now + KNOCK_TTL_MS, rawMeta.expiresAt);

    const record: KnockRecord = {
      knockId,
      roomCode: rawMeta.roomCode,
      displayName,
      tokenHash,
      createdAt: now,
      expiresAt,
      status: 'pending',
    };
    await this.ctx.storage.put(`${KNOCK_PREFIX}${knockId}`, record);
    this.knockBurstTimestamps.push(now);

    // Notify ONLY the host socket(s) of the pending knock.
    const hostFrame: ServerSignalingMessage = {
      v: PROTOCOL_VERSION,
      type: 'knock-request',
      roomCode: rawMeta.roomCode,
      knockId,
      displayName,
      createdAt: now,
      expiresAt,
    };
    for (const { ws, attachment } of this.getStudentSockets()) {
      if (attachment.role === 'host') {
        sendJson(ws, hostFrame);
      }
    }

    const response: KnockRoomResponse = {
      knockId,
      knockToken,
      expiresAt,
    };
    return jsonResponse(response, 201);
  }

  private async handleKnockStatus(request: Request, now: number): Promise<Response> {
    const meta = await this.expireRoomIfNeeded(now);
    if (!meta) {
      const expired: KnockStatusResponse = { status: 'expired' };
      return jsonResponse(expired, 200);
    }

    let body: { knockId?: unknown; knockToken?: unknown };
    try {
      body = (await request.json()) as { knockId?: unknown; knockToken?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    if (
      typeof body.knockId !== 'string' ||
      typeof body.knockToken !== 'string' ||
      !isValidTicket(body.knockToken)
    ) {
      return jsonResponse({ error: 'invalid_knock_token' }, 403);
    }

    const knockKey = `${KNOCK_PREFIX}${body.knockId}`;
    const record = await this.ctx.storage.get<KnockRecord>(knockKey);
    if (!record) {
      return jsonResponse({ error: 'knock_not_found' }, 404);
    }

    const candidateHash = await sha256Hex(body.knockToken);
    if (!constantTimeEqual(candidateHash, record.tokenHash)) {
      return jsonResponse({ error: 'invalid_knock_token' }, 403);
    }

    if (record.status === 'pending') {
      if (now >= record.expiresAt) {
        await this.ctx.storage.delete(knockKey);
        const expired: KnockStatusResponse = { status: 'expired' };
        return jsonResponse(expired, 200);
      }
      const pending: KnockStatusResponse = { status: 'pending', expiresAt: record.expiresAt };
      return jsonResponse(pending, 200);
    }

    if (record.status === 'denied') {
      await this.ctx.storage.delete(knockKey);
      const denied: KnockStatusResponse = { status: 'denied' };
      return jsonResponse(denied, 200);
    }

    // Approved: atomically consume record so replay is impossible.
    await this.ctx.storage.delete(knockKey);
    const approved = record.approvedSession;
    if (!approved) {
      const expired: KnockStatusResponse = { status: 'expired' };
      return jsonResponse(expired, 200);
    }
    const response: KnockStatusResponse = {
      status: 'approved',
      roomCode: record.roomCode,
      peerId: approved.peerId,
      role: 'participant',
      nickname: approved.nickname,
      mode: approved.mode,
      locked: approved.locked,
      expiresAt: approved.expiresAt,
      wsTicket: approved.wsTicket,
      sessionToken: approved.sessionToken,
    };
    return jsonResponse(response, 200);
  }

  private async handleCompanionPair(request: Request, now: number): Promise<Response> {
    const meta = await this.expireRoomIfNeeded(now);
    if (meta?.mode && meta.mode !== 'study') return jsonResponse({ error: 'study_only' }, 403);
    if (!meta) {
      return jsonResponse({ error: 'room_not_found_or_expired' }, 404);
    }

    let body: { sessionToken?: unknown };
    try {
      body = (await request.json()) as { sessionToken?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    if (!isValidTicket(body.sessionToken) || body.sessionToken.length < 24) {
      return jsonResponse({ error: 'invalid_session' }, 403);
    }

    const sessionHash = await sha256Hex(body.sessionToken);
    const session = await this.ctx.storage.get<SessionRecord>(`${SESSION_PREFIX}${sessionHash}`);
    if (
      !session ||
      !constantTimeEqual(sessionHash, session.sessionTokenHash) ||
      session.roomCode !== meta.roomCode ||
      now >= session.expiresAt
    ) {
      return jsonResponse({ error: 'invalid_session' }, 403);
    }

    // Enforce at most 1 active companion per room in the pilot.
    const liveCompanions = this.getCompanionSockets();
    if (liveCompanions.length >= MAX_COMPANIONS_PER_ROOM) {
      return jsonResponse({ error: 'companion_already_active' }, 409);
    }

    const compState = await this.getCompanionState();
    const pairGen = compState.nextPairGen;
    const pairingSecret = generateSecretToken(24); // 192 bits >= 128-bit requirement
    const tokenHash = await sha256Hex(pairingSecret);
    const expiresAt = Math.min(now + PAIRING_TTL_MS, meta.expiresAt);

    const record: PairingTokenRecord = {
      roomCode: meta.roomCode,
      ownerPeerId: session.peerId,
      ownerNickname: session.nickname,
      pairGen,
      tokenHash,
      createdAt: now,
      expiresAt,
      redeemed: false,
    };

    await this.ctx.storage.put(`${PAIR_PREFIX}${tokenHash}`, record);
    await this.ctx.storage.put(COMPANION_STATE_KEY, {
      ...compState,
      nextPairGen: pairGen + 1,
    } satisfies CompanionRoomState);

    const response: CompanionPairResponse = {
      roomCode: meta.roomCode,
      ownerPeerId: session.peerId,
      pairGen,
      pairingSecret,
      expiresAt,
    };

    return jsonResponse(response, 201);
  }

  private async handleCompanionRedeem(request: Request, now: number): Promise<Response> {
    const meta = await this.expireRoomIfNeeded(now);
    if (meta?.mode && meta.mode !== 'study') return jsonResponse({ error: 'study_only' }, 403);
    if (!meta) {
      return jsonResponse({ error: 'room_not_found_or_expired' }, 404);
    }

    let body: { pairingSecret?: unknown };
    try {
      body = (await request.json()) as { pairingSecret?: unknown };
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }

    if (
      typeof body.pairingSecret !== 'string' ||
      !isValidFragmentSecret(body.pairingSecret) ||
      body.pairingSecret.length < 22
    ) {
      return jsonResponse({ error: 'invalid_or_expired_pairing' }, 403);
    }

    const tokenHash = await sha256Hex(body.pairingSecret);
    const key = `${PAIR_PREFIX}${tokenHash}`;
    const record = await this.ctx.storage.get<PairingTokenRecord>(key);

    if (
      !record ||
      !constantTimeEqual(tokenHash, record.tokenHash) ||
      record.redeemed ||
      record.roomCode !== meta.roomCode ||
      now >= record.expiresAt
    ) {
      return jsonResponse({ error: 'invalid_or_expired_pairing' }, 403);
    }

    const compState = await this.getCompanionState();
    if (record.pairGen <= compState.revokedUpToGen) {
      return jsonResponse({ error: 'invalid_or_expired_pairing' }, 403);
    }

    if (this.getCompanionSockets().length >= MAX_COMPANIONS_PER_ROOM) {
      return jsonResponse({ error: 'companion_already_active' }, 409);
    }

    const ownerConnected = this.getStudentSockets().some(
      ({ attachment }) => attachment.peerId === record.ownerPeerId
    );
    if (!ownerConnected) {
      return jsonResponse({ error: 'owner_not_connected' }, 404);
    }

    // Atomic single-use redemption persisted to DO storage.
    await this.ctx.storage.put(key, {
      ...record,
      redeemed: true,
    } satisfies PairingTokenRecord);

    const companionPeerId = generatePeerId();
    const wsTicket = generateSecretToken(24);
    const ticketHash = await sha256Hex(wsTicket);

    const ticketRecord: TicketRecord = {
      peerId: companionPeerId,
      role: 'companion',
      nickname: `${record.ownerNickname}'s phone`,
      roomCode: meta.roomCode,
      sessionId: generateSecretToken(12),
      createdAt: now,
      expiresAt: Math.min(now + TICKET_TTL_MS, meta.expiresAt),
      consumed: false,
      ownerPeerId: record.ownerPeerId,
      pairGen: record.pairGen,
    };
    await this.ctx.storage.put(`${TICKET_PREFIX}${ticketHash}`, ticketRecord);

    const response: CompanionRedeemResponse = {
      roomCode: meta.roomCode,
      ownerPeerId: record.ownerPeerId,
      ownerNickname: record.ownerNickname,
      companionPeerId,
      pairGen: record.pairGen,
      wsTicket,
      expiresAt: meta.expiresAt,
    };

    return jsonResponse(response, 200);
  }

  private async handleWebSocketUpgrade(request: Request, now: number): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return jsonResponse({ error: 'upgrade_required' }, 426);
    }

    const meta = await this.expireRoomIfNeeded(now);
    if (!meta) {
      return jsonResponse({ error: 'room_not_found_or_expired' }, 404);
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);
    const initialAttachment: SocketAttachment = {
      authenticated: false,
      roomCode: meta.roomCode,
      connectedAt: now,
    };
    server.serializeAttachment(initialAttachment);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const now = Date.now();

    if (!this.checkRateLimit(ws, now)) {
      sendError(ws, 'rate_limited', 'Too many signaling messages. Please slow down.');
      return;
    }

    const parsed = parseClientSignalingMessage(message);
    if (!parsed.ok) {
      sendError(ws, parsed.code, parsed.message);
      const current = readAttachment(ws);
      if (!current?.authenticated) {
        try {
          ws.close(4003, 'Authentication required');
        } catch {
          // Ignore close errors.
        }
      }
      return;
    }

    const meta = await this.expireRoomIfNeeded(now);
    if (!meta) {
      sendError(ws, 'room_expired', 'This study room has expired.');
      try {
        ws.close(4001, 'Room expired');
      } catch {
        // Ignore close errors.
      }
      return;
    }

    const attachment = readAttachment(ws);
    if (!attachment) {
      sendError(ws, 'unauthenticated', 'Socket session metadata is missing.');
      try {
        ws.close(4003, 'Unauthenticated');
      } catch {
        // Ignore close errors.
      }
      return;
    }

    const msg = parsed.message;

    if (!attachment.authenticated) {
      if (msg.type !== 'auth') {
        sendError(ws, 'unauthenticated', 'First WebSocket frame must be a valid auth message.');
        try {
          ws.close(4003, 'Authentication required');
        } catch {
          // Ignore close errors.
        }
        return;
      }

      if (msg.roomCode !== attachment.roomCode || msg.roomCode !== meta.roomCode) {
        sendError(ws, 'wrong_room', 'Authentication room code does not match this room.');
        try {
          ws.close(4003, 'Wrong room');
        } catch {
          // Ignore close errors.
        }
        return;
      }

      const ticketHash = await sha256Hex(msg.ticket);
      const ticketKey = `${TICKET_PREFIX}${ticketHash}`;
      const record = await this.ctx.storage.get<TicketRecord>(ticketKey);

      if (
        !record ||
        record.consumed ||
        record.roomCode !== meta.roomCode ||
        now >= record.expiresAt
      ) {
        sendError(ws, 'invalid_ticket', 'Signaling ticket is invalid, expired, or already used.');
        try {
          ws.close(4003, 'Invalid ticket');
        } catch {
          // Ignore close errors.
        }
        return;
      }

      if (record.role === 'companion' && meta.mode && meta.mode !== 'study') {
        await this.ctx.storage.delete(ticketKey);
        sendError(ws, 'invalid_ticket', 'Phone pairing requires Study Mode.');
        try {
          ws.close(4003, 'Phone pairing requires Study Mode');
        } catch {
          // Ignore close errors.
        }
        return;
      }
      if (record.role === 'companion') {
        const compState = await this.getCompanionState();
        if (
          !record.ownerPeerId ||
          !record.pairGen ||
          record.pairGen <= compState.revokedUpToGen
        ) {
          sendError(ws, 'stale_pair_gen', 'This pairing generation has been revoked.');
          try {
            ws.close(4010, 'Stale pairing generation');
          } catch {
            // Ignore close errors.
          }
          return;
        }
        if (this.getCompanionSockets().length >= MAX_COMPANIONS_PER_ROOM) {
          sendError(ws, 'room_full', 'Only one active companion camera is allowed per room.');
          try {
            ws.close(4008, 'Companion limit reached');
          } catch {
            // Ignore close errors.
          }
          return;
        }

        await this.ctx.storage.put(ticketKey, { ...record, consumed: true });
        await this.ctx.storage.put(COMPANION_STATE_KEY, {
          ...compState,
          active: {
            companionPeerId: record.peerId,
            ownerPeerId: record.ownerPeerId,
            pairGen: record.pairGen,
          },
        } satisfies CompanionRoomState);

        const nextAttachment: SocketAttachment = {
          authenticated: true,
          peerId: record.peerId,
          role: 'companion',
          nickname: record.nickname,
          roomCode: record.roomCode,
          sessionId: record.sessionId,
          connectedAt: now,
          ownerPeerId: record.ownerPeerId,
          pairGen: record.pairGen,
        };
        ws.serializeAttachment(nextAttachment);

        sendJson(ws, {
          v: PROTOCOL_VERSION,
          type: 'authenticated', relayPolicy: meta.networkMode ?? 'auto',
          roomCode: record.roomCode,
          peerId: record.peerId,
          role: 'companion',
          nickname: record.nickname,
          doInstanceId: this.doInstanceId,
          expiresAt: meta.expiresAt,
          ownerPeerId: record.ownerPeerId,
          pairGen: record.pairGen,
        });

        return;
      }

      // Standard student authentication
      const studentSockets = this.getStudentSockets();
      const otherPeersCount = studentSockets.filter(
        ({ attachment: a }) => a.peerId !== record.peerId
      ).length;
      if (otherPeersCount >= MAX_ROOM_PARTICIPANTS) {
        sendError(ws, 'room_full', 'Room has reached the maximum of 4 participants.');
        try {
          ws.close(4008, 'Room full');
        } catch {
          // Ignore close errors.
        }
        return;
      }

      // Mark ticket consumed in persistent DO storage before accepting the peer.
      await this.ctx.storage.put(ticketKey, {
        ...record,
        consumed: true,
      });

      // If this peer is reconnecting while an older socket is still open, close the stale socket.
      for (const existing of studentSockets) {
        if (existing.attachment.peerId === record.peerId && existing.ws !== ws) {
          this.supersededSockets.add(existing.ws);
          // A closing socket may remain in getWebSockets() until its close callback.
          existing.ws.serializeAttachment({
            authenticated: false,
            roomCode: record.roomCode,
            connectedAt: existing.attachment.connectedAt,
          });
          try {
            existing.ws.close(4009, 'Superseded by reconnect');
          } catch {
            // Ignore close errors.
          }
        }
      }

      const nextAttachment: SocketAttachment = {
        authenticated: true,
        peerId: record.peerId,
        role: record.role,
        nickname: record.nickname,
        roomCode: record.roomCode,
        sessionId: record.sessionId,
        connectedAt: now,
      };
      ws.serializeAttachment(nextAttachment);

      sendJson(ws, {
        v: PROTOCOL_VERSION,
        type: 'authenticated', relayPolicy: meta.networkMode ?? 'auto',
        roomCode: record.roomCode,
        peerId: record.peerId,
        role: record.role,
        nickname: record.nickname,
        doInstanceId: this.doInstanceId,
        expiresAt: meta.expiresAt,
      });

      await this.broadcastPresence(record.roomCode);

      if (record.role === 'host' && typeof this.ctx.storage.list === 'function') {
        const pendingKnocks = await this.ctx.storage.list<KnockRecord>({ prefix: KNOCK_PREFIX });
        for (const [, k] of pendingKnocks.entries()) {
          if (k.status === 'pending' && now < k.expiresAt) {
            sendJson(ws, {
              v: PROTOCOL_VERSION,
              type: 'knock-request',
              roomCode: k.roomCode,
              knockId: k.knockId,
              displayName: k.displayName,
              createdAt: k.createdAt,
              expiresAt: k.expiresAt,
            });
          }
        }
      }
      return;
    }

    // Authenticated socket handling.
    if (msg.roomCode !== attachment.roomCode) {
      sendError(ws, 'wrong_room', 'Message room code does not match this room.');
      return;
    }

    switch (msg.type) {
      case 'auth': {
        sendError(ws, 'invalid_field', 'Socket is already authenticated.');
        return;
      }

      case 'room-mode-set': {
        if (attachment.role !== 'host') {
          sendError(ws, 'host_only', 'Only the host can change room mode.');
          return;
        }
        if ((meta.mode ?? 'study') === msg.mode) return;
        const pair = (await this.getCompanionState()).active;
        if (pair) await this.revokeActiveCompanion(meta.roomCode, pair.pairGen, 'mode_changed');
        for (const peer of this.getStudentSockets()) {
          if (peer.attachment.presenting) peer.ws.serializeAttachment({ ...peer.attachment, presenting: false });
        }
        await this.ctx.storage.put(META_KEY, { ...meta, mode: msg.mode });
        await this.broadcastPresence(meta.roomCode);
        return;
      }
      case 'room-lock-set': {
        if (attachment.role !== 'host') {
          sendError(ws, 'unauthorized_host_action', 'Only the host can lock or unlock the room.');
          return;
        }
        await this.ctx.storage.put(META_KEY, { ...meta, locked: msg.locked });
        await this.broadcastPresence(meta.roomCode);
        return;
      }
      case 'peer-kick': {
        if (attachment.role !== 'host') {
          sendError(ws, 'unauthorized_host_action', 'Only the host can remove a participant.');
          return;
        }
        if (msg.targetPeerId === attachment.peerId) {
          sendError(ws, 'invalid_field', 'Host cannot remove themselves.');
          return;
        }
        const target = this.getStudentSockets().find(
          (entry) => entry.attachment.peerId === msg.targetPeerId
        );
        if (!target) {
          sendError(ws, 'peer_not_found', 'Target participant is not connected.');
          return;
        }
        // Revoke all stored session tokens & pending tickets for the kicked peer so they cannot auto-reconnect.
        const sessions = await this.ctx.storage.list<SessionRecord>({ prefix: SESSION_PREFIX });
        const keysToDelete: string[] = [];
        for (const [key, rec] of sessions.entries()) {
          if (rec.peerId === msg.targetPeerId) {
            keysToDelete.push(key);
          }
        }
        const tickets = await this.ctx.storage.list<TicketRecord>({ prefix: TICKET_PREFIX });
        for (const [key, rec] of tickets.entries()) {
          if (rec.peerId === msg.targetPeerId) {
            keysToDelete.push(key);
          }
        }
        if (keysToDelete.length > 0) {
          await this.ctx.storage.delete(keysToDelete);
        }
        // If the kicked peer owned an active phone companion, revoke it too.
        const pair = (await this.getCompanionState()).active;
        if (pair && pair.ownerPeerId === msg.targetPeerId) {
          await this.revokeActiveCompanion(meta.roomCode, pair.pairGen, 'owner_removed');
        }
        sendJson(target.ws, {
          v: PROTOCOL_VERSION,
          type: 'kicked',
          roomCode: meta.roomCode,
          reason: 'removed_by_host',
        });
        this.supersededSockets.add(target.ws);
        try {
          target.ws.close(4011, 'kicked_by_host');
        } catch {
          // Ignore already-closed sockets.
        }
        this.broadcastPeerLeft(meta.roomCode, msg.targetPeerId, target.ws);
        await this.broadcastPresence(meta.roomCode);
        return;
      }
      case 'knock-decision': {
        if (attachment.role !== 'host') {
          sendError(ws, 'unauthorized_host_action', 'Only the host can approve or deny join requests.');
          return;
        }
        const knockKey = `${KNOCK_PREFIX}${msg.knockId}`;
        const record = await this.ctx.storage.get<KnockRecord>(knockKey);
        if (!record || record.status !== 'pending' || now >= record.expiresAt) {
          if (record && now >= record.expiresAt) {
            await this.ctx.storage.delete(knockKey);
          }
          sendJson(ws, {
            v: PROTOCOL_VERSION,
            type: 'knock-resolved',
            roomCode: meta.roomCode,
            knockId: msg.knockId,
            status: 'expired',
          });
          return;
        }

        if (msg.decision === 'deny') {
          await this.ctx.storage.put(knockKey, { ...record, status: 'denied' } satisfies KnockRecord);
          sendJson(ws, {
            v: PROTOCOL_VERSION,
            type: 'knock-resolved',
            roomCode: meta.roomCode,
            knockId: msg.knockId,
            status: 'denied',
          });
          return;
        }

        // Re-check 4-student cap before minting session.
        if (this.getStudentSockets().length >= MAX_ROOM_PARTICIPANTS) {
          sendError(ws, 'room_full', 'Room has reached the maximum of 4 participants.');
          return;
        }

        const peerId = generatePeerId();
        const { wsTicket, sessionToken } = await this.issueSessionAndTicket({
          peerId,
          role: 'participant',
          nickname: record.displayName,
          roomCode: meta.roomCode,
          roomExpiresAt: meta.expiresAt,
          now,
        });

        await this.ctx.storage.put(knockKey, {
          ...record,
          status: 'approved',
          approvedSession: {
            peerId,
            nickname: record.displayName,
            mode: meta.mode ?? 'study',
            locked: Boolean(meta.locked),
            expiresAt: meta.expiresAt,
            wsTicket,
            sessionToken: sessionToken ?? '',
          },
        } satisfies KnockRecord);

        sendJson(ws, {
          v: PROTOCOL_VERSION,
          type: 'knock-resolved',
          roomCode: meta.roomCode,
          knockId: msg.knockId,
          status: 'approved',
        });
        return;
      }
      case 'stage-set': {
        if (attachment.role === 'companion') {
          sendError(ws, 'invalid_field', 'Companions cannot claim the screen-share stage.');
          return;
        }
        // Only a transient socket flag. Disconnecting releases the slot automatically.
        if (!msg.active || !this.getStudentSockets().some((p) => p.attachment.presenting)) {
          ws.serializeAttachment({ ...attachment, presenting: msg.active });
        }
        await this.broadcastPresence(meta.roomCode);
        return;
      }
      case 'relay-policy': {
        if (attachment.role !== 'host') {
          sendError(ws, 'host_only', 'Only the host can change relay policy.');
          return;
        }
        await this.ctx.storage.put(META_KEY, { ...meta, networkMode: msg.policy });
        for (const peer of this.getAuthenticatedSockets()) sendJson(peer.ws, msg);
        return;
      }
      case 'wake-probe': {
        const rosterCount = this.getStudentSockets().length;
        sendJson(ws, {
          v: PROTOCOL_VERSION,
          type: 'wake-ack',
          roomCode: attachment.roomCode,
          doInstanceId: this.doInstanceId,
          rosterCount,
        });
        return;
      }

      // Only announce a pair once the phone has attached its camera and signal handlers.
      // A repeat request asks the same owner to restart ICE without redeeming another QR.
      case 'companion-ready': {
        const { active, revokedUpToGen } = await this.getCompanionState();
        if (
          attachment.role !== 'companion' ||
          active?.companionPeerId !== attachment.peerId ||
          active.pairGen !== msg.pairGen ||
          attachment.pairGen !== msg.pairGen ||
          msg.pairGen <= revokedUpToGen
        ) {
          sendError(ws, 'stale_pair_gen', 'This companion pairing is not active.');
          return;
        }
        // Notify ONLY the bound owner socket — never classmates.
        const ownerSocket = this.getStudentSockets().find(
          ({ attachment: a }) => a.peerId === active.ownerPeerId
        );
        if (ownerSocket) {
          sendJson(ownerSocket.ws, {
            v: PROTOCOL_VERSION,
            type: 'companion-paired',
            roomCode: attachment.roomCode,
            companionPeerId: active.companionPeerId,
            ownerPeerId: active.ownerPeerId,
            pairGen: active.pairGen,
          });
        }
        return;
      }

      case 'companion-revoke': {
        const compState = await this.getCompanionState();
        const active = compState.active;
        const isCompanionSelf =
          attachment.role === 'companion' && attachment.pairGen === msg.pairGen;
        const isBoundOwner =
          attachment.role !== 'companion' &&
          active !== null &&
          active.ownerPeerId === attachment.peerId &&
          active.pairGen === msg.pairGen;

        if (!isCompanionSelf && !isBoundOwner) {
          sendError(
            ws,
            'unauthorized_companion_target',
            'Only the paired owner or companion device may revoke this pairing.'
          );
          return;
        }

        await this.revokeActiveCompanion(attachment.roomCode, msg.pairGen, 'revoked_by_user');
        return;
      }

      case 'leave': {
        const peerId = attachment.peerId;
        const roomCode = attachment.roomCode;
        const wasCompanion = attachment.role === 'companion';
        const pairGen = attachment.pairGen;

        ws.serializeAttachment({
          authenticated: false,
          roomCode,
          connectedAt: attachment.connectedAt,
        });
        this.supersededSockets.add(ws);
        try {
          ws.close(1000, 'Left room');
        } catch {
          // Ignore close errors.
        }

        if (wasCompanion && pairGen) {
          await this.revokeActiveCompanion(roomCode, pairGen, 'companion_left');
          return;
        }

        // If the leaving student owned an active companion, revoke it immediately.
        const compState = await this.getCompanionState();
        if (compState.active?.ownerPeerId === peerId) {
          await this.revokeActiveCompanion(roomCode, compState.active.pairGen, 'owner_left');
        }

        this.broadcastPeerLeft(roomCode, peerId, ws);
        await this.broadcastPresence(roomCode);
        await this.cleanupIfEmpty(true);
        return;
      }

      case 'turn-fallback-request': {
        await this.handleTurnFallback(ws, attachment, msg, meta);
        return;
      }

      case 'offer':
      case 'answer':
      case 'ice': {
        const authorized = await this.authorizePair(attachment, msg.to);
        if (!authorized.ok) {
          sendError(ws, authorized.code, authorized.message);
          return;
        }
        const { target } = authorized;

        if (msg.type === 'ice') {
          sendJson(target.ws, {
            v: PROTOCOL_VERSION,
            type: 'ice',
            roomCode: attachment.roomCode,
            from: attachment.peerId,
            to: msg.to,
            candidate: msg.candidate,
          });
        } else {
          sendJson(target.ws, {
            v: PROTOCOL_VERSION,
            type: msg.type,
            roomCode: attachment.roomCode,
            from: attachment.peerId,
            to: msg.to,
            sdp: msg.sdp,
          });
        }
      }
    }
  }

  /** One rule for who may signal whom, shared by SDP, ICE and relay requests. */
  private async authorizePair(sender: AuthenticatedAttachment, to: string): Promise<PairAuthorization> {
    const deny = (code: SignalingErrorCode, message: string): PairAuthorization => ({
      ok: false,
      code,
      message,
    });
    if (to === sender.peerId) {
      return deny('peer_not_found', 'Cannot forward signaling messages to yourself.');
    }

    const compState = await this.getCompanionState();
    const isActiveGen = (pairGen?: number) =>
      Boolean(pairGen) &&
      (pairGen ?? 0) > compState.revokedUpToGen &&
      compState.active?.pairGen === pairGen;

    // Companion sender may ONLY signal its bound owner with an active non-revoked pairGen.
    if (sender.role === 'companion') {
      if (!isActiveGen(sender.pairGen)) {
        return deny('stale_pair_gen', 'Companion pairing generation is no longer active.');
      }
      if (to !== sender.ownerPeerId) {
        return deny('unauthorized_companion_target', 'Companion may only signal its paired owner.');
      }
    }

    const target = this.getAuthenticatedSockets().find(
      ({ attachment }) => attachment.peerId === to && attachment.roomCode === sender.roomCode
    );
    if (!target) {
      return deny('peer_not_found', 'Target peer is not connected in this room.');
    }

    // Non-owner classmates MUST NOT signal or control another student's companion.
    if (target.attachment.role === 'companion') {
      if (sender.peerId !== target.attachment.ownerPeerId) {
        return deny(
          'unauthorized_companion_target',
          'Only the paired owner may signal this companion camera.'
        );
      }
      if (!isActiveGen(target.attachment.pairGen)) {
        return deny('stale_pair_gen', 'Companion pairing generation is no longer active.');
      }
    }
    return { ok: true, target };
  }

  private async budget<T>(path: string, body: object): Promise<T> {
    const namespace = this.env.BUDGET;
    if (!namespace) throw new Error('budget_unavailable');
    const stub = namespace.get(namespace.idFromName(BUDGET_OBJECT_NAME));
    const response = await stub.fetch(`https://budget.internal/internal/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('budget_rejected');
    return (await response.json()) as T;
  }

  /**
   * Issues relay credentials for one failing pair. The grant is reserved before anything is
   * minted, and only the two endpoints of that pair ever receive the result.
   */
  private async handleTurnFallback(
    ws: WebSocket,
    sender: AuthenticatedAttachment,
    msg: ClientTurnFallbackRequestMessage,
    meta: RoomMeta
  ): Promise<void> {
    const denyTo = (socket: WebSocket, targetPeerId: string, code: TurnDeniedCode) =>
      sendJson(socket, {
        v: PROTOCOL_VERSION,
        type: 'turn-denied',
        roomCode: meta.roomCode,
        targetPeerId,
        code,
        message: TURN_DENIED_MESSAGES[code],
      });

    const authorized = await this.authorizePair(sender, msg.targetPeerId);
    if (!authorized.ok) {
      denyTo(ws, msg.targetPeerId, 'unauthorized');
      return;
    }
    if ((meta.networkMode ?? 'auto') !== 'auto') {
      denyTo(ws, msg.targetPeerId, 'direct_only');
      return;
    }

    const { target } = authorized;
    const pairGen = sender.pairGen ?? target.attachment.pairGen;
    const pairKey =
      [sender.peerId, target.attachment.peerId].sort().join(':') + (pairGen ? `:g${pairGen}` : '');

    // Both ends of a failed link usually ask at once. One request serves them both.
    if (this.turnInFlight.has(pairKey)) return;
    this.turnInFlight.add(pairKey);
    try {
      const now = Date.now();
      const grantKey = `${TURN_GRANT_PREFIX}${pairKey}`;
      const grant = await this.ctx.storage.get<TurnGrantRecord>(grantKey);
      if (grant && now - grant.issuedAt < TURN_COALESCE_MS) return;

      const denyPair = (code: TurnDeniedCode) => {
        denyTo(ws, target.attachment.peerId, code);
        denyTo(target.ws, sender.peerId, code);
      };

      const isRenewal = msg.reason === 'relay_renewal';
      if (
        isRenewal &&
        (!grant ||
          now >= grant.expiresAt ||
          now < grant.issuedAt + (grant.expiresAt - grant.issuedAt) * RENEWAL_OPENS_AT)
      ) {
        denyTo(ws, target.attachment.peerId, 'renewal_not_eligible');
        return;
      }

      const provider = createTurnProvider(this.env);
      if (!provider || !this.env.BUDGET) {
        denyPair('turn_unavailable');
        return;
      }

      const [roomKey, requesterKey, pairHash, reservationId] = await Promise.all([
        sha256Hex(`room:${meta.roomCode}:${meta.createdAt}`),
        sha256Hex(`peer:${meta.roomCode}:${sender.peerId}`),
        sha256Hex(`pair:${meta.roomCode}:${pairKey}`),
        sha256Hex(`request:${meta.roomCode}:${pairKey}:${msg.requestId}`),
      ]);

      let reserved: ReserveResult;
      try {
        reserved = await this.budget<ReserveResult>('reserve', {
          reservationId,
          roomKey,
          requesterKey,
          pairKey: pairHash,
          renewal: isRenewal,
        });
      } catch {
        denyPair('turn_unavailable');
        return;
      }
      if (!reserved.ok) {
        denyPair(reserved.code);
        return;
      }
      if (reserved.duplicate) {
        denyTo(ws, target.attachment.peerId, 'duplicate_request');
        return;
      }

      let credentials: TurnCredentials;
      try {
        if ((await this.ctx.storage.get<RoomMeta>(META_KEY))?.networkMode === 'direct-only') {
          await this.budget('settle', { reservationId, issued: false });
          denyPair('direct_only');
          return;
        }
        credentials = await provider.mint();
      } catch (err) {
        // An unsettled reservation stays counted, so a failed call here only errs on caution.
        const notIssued = err instanceof TurnProviderError && err.notIssued;
        await this.budget('settle', { reservationId, issued: !notIssued }).catch(() => undefined);
        denyPair('provider_error');
        return;
      }
      await this.budget('settle', { reservationId, issued: true }).catch(() => undefined);

      // The pair may have left or been revoked while the provider was answering.
      const current = readAttachment(ws);
      const stillAuthorized =
        current?.authenticated && current.peerId === sender.peerId
          ? await this.authorizePair(current, msg.targetPeerId)
          : null;
      if (!stillAuthorized?.ok || stillAuthorized.target.ws !== target.ws) return;

      if ((await this.ctx.storage.get<RoomMeta>(META_KEY))?.networkMode === 'direct-only') {
        denyPair('direct_only');
        return;
      }
      await this.ctx.storage.put(grantKey, {
        issuedAt: now,
        expiresAt: credentials.expiresAt,
      } satisfies TurnGrantRecord);

      for (const [socket, targetPeerId] of [
        [ws, target.attachment.peerId],
        [target.ws, sender.peerId],
      ] as const) {
        sendJson(socket, {
          v: PROTOCOL_VERSION,
          type: 'turn-credentials',
          roomCode: meta.roomCode,
          pairKey,
          targetPeerId,
          iceServers: credentials.iceServers,
          ttlSeconds: credentials.ttlSeconds,
          expiresAt: credentials.expiresAt,
          isRenewal,
        });
      }
    } finally {
      this.turnInFlight.delete(pairKey);
    }
  }

  public async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketClosed(ws);
  }

  public async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketClosed(ws);
  }

  private async handleSocketClosed(ws: WebSocket): Promise<void> {
    if (this.supersededSockets.has(ws)) {
      return;
    }

    const attachment = readAttachment(ws);
    if (!attachment?.authenticated) {
      return;
    }

    ws.serializeAttachment({
      authenticated: false,
      roomCode: attachment.roomCode,
      connectedAt: attachment.connectedAt,
    });

    if (attachment.role === 'companion' && attachment.pairGen) {
      await this.revokeActiveCompanion(attachment.roomCode, attachment.pairGen, 'disconnected');
      return;
    }

    const compState = await this.getCompanionState();
    if (compState.active?.ownerPeerId === attachment.peerId) {
      await this.revokeActiveCompanion(
        attachment.roomCode,
        compState.active.pairGen,
        'owner_disconnected'
      );
    }

    this.broadcastPeerLeft(attachment.roomCode, attachment.peerId, ws);
    await this.broadcastPresence(attachment.roomCode);
    await this.cleanupIfEmpty(false);
  }

  private async cleanupIfEmpty(explicitLeave: boolean): Promise<void> {
    const remaining = this.getStudentSockets().length;
    if (remaining > 0) {
      return;
    }

    const now = Date.now();
    const meta = await this.ctx.storage.get<RoomMeta>(META_KEY);
    if (!meta || explicitLeave || now >= meta.expiresAt) {
      this.activePeers.clear();
      await this.ctx.storage.deleteAll();
    }
  }
}
