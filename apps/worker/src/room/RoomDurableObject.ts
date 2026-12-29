import {
  MAX_ROOM_PARTICIPANTS,
  PROTOCOL_VERSION,
  ROOM_TTL_MS,
  TICKET_TTL_MS,
  isValidFragmentSecret,
  isValidTicket,
  parseClientSignalingMessage,
  sanitizeNickname,
  type CreateRoomResponse,
  type ExchangeSessionResponse,
  type PeerInfo,
  type PeerRole,
  type ReconnectSessionResponse,
  type ServerErrorMessage,
  type ServerSignalingMessage,
  type SignalingErrorCode,
} from '@platform-lounge/protocol';
import {
  constantTimeEqual,
  generatePeerId,
  generateSecretToken,
  sha256Hex,
} from './crypto.js';

export interface RoomMeta {
  readonly roomCode: string;
  readonly inviteHash: string;
  readonly hostId: string;
  readonly createdAt: number;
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
}

interface SessionRecord {
  readonly peerId: string;
  readonly role: PeerRole;
  readonly nickname: string;
  readonly roomCode: string;
  readonly sessionId: string;
  readonly sessionTokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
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
      readonly role: PeerRole;
      readonly nickname: string;
      readonly roomCode: string;
      readonly sessionId: string;
      readonly connectedAt: number;
    };

interface RateLimitState {
  windowStart: number;
  count: number;
}

const META_KEY = 'room:meta';
const TICKET_PREFIX = 'ticket:';
const SESSION_PREFIX = 'session:';
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MESSAGES = 60;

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
 * SQLite-backed Durable Object managing Phase 1 WebSocket signaling for a single room.
 *
 * Uses the WebSocket Hibernation API exclusively:
 * - Accepts sockets via `this.ctx.acceptWebSocket(server)`
 * - Persists compact participant metadata via `ws.serializeAttachment(...)`
 * - Reconstructs the active roster from `this.ctx.getWebSockets()` + `ws.deserializeAttachment()`
 * - Auto-responds to `"ping"` with `"pong"` without waking hibernated instances
 * - Uses zero `setInterval` or periodic JS timers
 */
export class RoomDurableObject {
  private readonly ctx: DurableObjectState;
  private readonly doInstanceId: string;
  private readonly rateLimits = new WeakMap<WebSocket, RateLimitState>();
  private readonly supersededSockets = new WeakSet<WebSocket>();
  private readonly activePeers = new Map<string, PeerInfo>();

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    this.doInstanceId = generateSecretToken(6);

    if (
      typeof WebSocketRequestResponsePair !== 'undefined' &&
      typeof this.ctx.setWebSocketAutoResponse === 'function'
    ) {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }

    // Reconstruct active roster from accepted hibernated sockets on wake.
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
      const attachment = readAttachment(ws);
      if (attachment?.authenticated) {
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
      const attachment = readAttachment(ws);
      if (attachment?.authenticated) {
        result.push({ ws, attachment });
      }
    }
    return result;
  }

  private broadcastPresence(roomCode: string): void {
    const authenticated = this.getAuthenticatedSockets();
    const peers: PeerInfo[] = authenticated
      .map(({ attachment }) => ({
        peerId: attachment.peerId,
        role: attachment.role,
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
      roomCode,
      peers,
    };

    for (const { ws } of authenticated) {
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
    for (const { ws } of this.getAuthenticatedSockets()) {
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
    role: PeerRole;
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

  public async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const now = Date.now();

    if (request.method === 'POST' && url.pathname === '/internal/create') {
      return this.handleCreate(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/session') {
      return this.handleExchangeSession(request, now);
    }

    if (request.method === 'POST' && url.pathname === '/internal/reconnect') {
      return this.handleReconnect(request, now);
    }

    if (request.method === 'GET' && url.pathname === '/internal/ws') {
      return this.handleWebSocketUpgrade(request, now);
    }

    return jsonResponse({ error: 'not_found' }, 404);
  }

  private async handleCreate(request: Request, now: number): Promise<Response> {
    let body: { roomCode?: unknown; nickname?: unknown };
    try {
      body = (await request.json()) as { roomCode?: unknown; nickname?: unknown };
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

    const meta: RoomMeta = {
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

    const activeCount = this.getAuthenticatedSockets().length;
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

    const otherActiveCount = this.getAuthenticatedSockets().filter(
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
      roomCode: record.roomCode,
      expiresAt: meta.expiresAt,
      peerId: record.peerId,
      role: record.role,
      nickname: record.nickname,
      wsTicket,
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

      const authenticatedSockets = this.getAuthenticatedSockets();
      const otherPeersCount = authenticatedSockets.filter(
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
      for (const existing of authenticatedSockets) {
        if (existing.attachment.peerId === record.peerId && existing.ws !== ws) {
          this.supersededSockets.add(existing.ws);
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
        type: 'authenticated',
        roomCode: record.roomCode,
        peerId: record.peerId,
        role: record.role,
        nickname: record.nickname,
        doInstanceId: this.doInstanceId,
        expiresAt: meta.expiresAt,
      });

      this.broadcastPresence(record.roomCode);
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

      case 'wake-probe': {
        const rosterCount = this.getAuthenticatedSockets().length;
        sendJson(ws, {
          v: PROTOCOL_VERSION,
          type: 'wake-ack',
          roomCode: attachment.roomCode,
          doInstanceId: this.doInstanceId,
          rosterCount,
        });
        return;
      }

      case 'leave': {
        const peerId = attachment.peerId;
        const roomCode = attachment.roomCode;
        // Mark unauthenticated before closing so presence excludes this socket immediately.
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
        this.broadcastPeerLeft(roomCode, peerId, ws);
        this.broadcastPresence(roomCode);
        await this.cleanupIfEmpty(true);
        return;
      }

      case 'offer':
      case 'answer':
      case 'ice': {
        if (msg.to === attachment.peerId) {
          sendError(ws, 'peer_not_found', 'Cannot forward signaling messages to yourself.');
          return;
        }

        const target = this.getAuthenticatedSockets().find(
          ({ attachment: candidate }) =>
            candidate.peerId === msg.to && candidate.roomCode === attachment.roomCode
        );

        if (!target) {
          sendError(ws, 'peer_not_found', 'Target peer is not connected in this room.');
          return;
        }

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

    // Demote attachment so remaining sockets see an accurate roster immediately.
    ws.serializeAttachment({
      authenticated: false,
      roomCode: attachment.roomCode,
      connectedAt: attachment.connectedAt,
    });

    this.broadcastPeerLeft(attachment.roomCode, attachment.peerId, ws);
    this.broadcastPresence(attachment.roomCode);
    await this.cleanupIfEmpty(false);
  }

  private async cleanupIfEmpty(explicitLeave: boolean): Promise<void> {
    const remaining = this.getAuthenticatedSockets().length;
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
