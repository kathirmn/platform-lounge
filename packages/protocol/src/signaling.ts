import { isValidRoomCode } from './invite.js';

export const PROTOCOL_VERSION = 1 as const;
export const MAX_SIGNALING_FRAME_BYTES = 16 * 1024;
export const MAX_SDP_BYTES = 12 * 1024;
export const MAX_ICE_CANDIDATE_BYTES = 2 * 1024;
export const MAX_ROOM_PARTICIPANTS = 4;
export const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
export const TICKET_TTL_MS = 2 * 60 * 1000;
export const MIN_INVITE_SECRET_BYTES = 16;
export const MAX_NICKNAME_LENGTH = 32;

export type PeerRole = 'host' | 'participant' | 'companion';

export interface PeerInfo {
  readonly peerId: string;
  readonly role: 'host' | 'participant';
  readonly nickname: string;
  readonly connectedAt: number;
}

export interface IceCandidatePayload {
  readonly candidate: string;
  readonly sdpMid?: string | null;
  readonly sdpMLineIndex?: number | null;
  readonly usernameFragment?: string | null;
}

export interface ClientAuthMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'auth';
  readonly roomCode: string;
  readonly ticket: string;
}

export interface ClientOfferMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'offer';
  readonly roomCode: string;
  readonly to: string;
  readonly sdp: string;
}

export interface ClientAnswerMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'answer';
  readonly roomCode: string;
  readonly to: string;
  readonly sdp: string;
}

export interface ClientIceMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'ice';
  readonly roomCode: string;
  readonly to: string;
  readonly candidate: IceCandidatePayload;
}

export interface ClientLeaveMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'leave';
  readonly roomCode: string;
}

export interface ClientWakeProbeMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'wake-probe';
  readonly roomCode: string;
}

export interface ClientCompanionReadyMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'companion-ready';
  readonly roomCode: string;
  readonly pairGen: number;
}

export interface ClientCompanionRevokeMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'companion-revoke';
  readonly roomCode: string;
  readonly pairGen: number;
}

export type TurnFallbackReason = 'ice_failed' | 'direct_timeout' | 'relay_renewal';

/** Asks for relay credentials for ONE failing pair. Never sent on join or pairing. */
export interface ClientTurnFallbackRequestMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'turn-fallback-request';
  readonly roomCode: string;
  readonly targetPeerId: string;
  readonly reason: TurnFallbackReason;
  readonly requestId: string;
}

interface RelayPolicyMessage {
  readonly v: 1;
  readonly roomCode: string;
  readonly type: 'relay-policy';
  readonly policy: 'auto' | 'direct-only';
}

export type RoomMode = 'study' | 'hangout' | 'call';

export type ClientSignalingMessage =
  | { v: 1; type: 'room-mode-set'; roomCode: string; mode: RoomMode }
  | { v: 1; type: 'room-lock-set'; roomCode: string; locked: boolean }
  | { v: 1; type: 'peer-kick'; roomCode: string; targetPeerId: string }
  | { v: 1; type: 'knock-decision'; roomCode: string; knockId: string; decision: 'approve' | 'deny' }
  | { v: 1; type: 'stage-set'; roomCode: string; active: boolean }
  | RelayPolicyMessage
  | ClientTurnFallbackRequestMessage
  | ClientAuthMessage
  | ClientOfferMessage
  | ClientAnswerMessage
  | ClientIceMessage
  | ClientLeaveMessage
  | ClientWakeProbeMessage
  | ClientCompanionRevokeMessage
  | ClientCompanionReadyMessage;

export type SignalingErrorCode =
  | 'host_only'
  | 'unauthorized_host_action'
  | 'room_locked'
  | 'binary_not_allowed'
  | 'frame_too_large'
  | 'invalid_json'
  | 'unsupported_version'
  | 'forbidden_payload'
  | 'unknown_type'
  | 'unknown_field'
  | 'spoofed_sender'
  | 'invalid_field'
  | 'unauthenticated'
  | 'invalid_ticket'
  | 'room_expired'
  | 'room_full'
  | 'wrong_room'
  | 'peer_not_found'
  | 'unauthorized_companion_target'
  | 'stale_pair_gen'
  | 'rate_limited';

export interface ServerAuthenticatedMessage {
  readonly relayPolicy?: 'auto' | 'direct-only';
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'authenticated';
  readonly roomCode: string;
  readonly peerId: string;
  readonly role: PeerRole;
  readonly nickname: string;
  readonly doInstanceId: string;
  readonly expiresAt: number;
  readonly ownerPeerId?: string;
  readonly pairGen?: number;
}

export interface ServerPresenceMessage {
  readonly presenter?: string | null;
  readonly mode?: RoomMode;
  readonly locked?: boolean;
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'presence';
  readonly roomCode: string;
  readonly peers: readonly PeerInfo[];
}

export interface ServerKickedMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'kicked';
  readonly roomCode: string;
  readonly reason: string;
}

export interface ServerOfferMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'offer';
  readonly roomCode: string;
  readonly from: string;
  readonly to: string;
  readonly sdp: string;
}

export interface ServerAnswerMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'answer';
  readonly roomCode: string;
  readonly from: string;
  readonly to: string;
  readonly sdp: string;
}

export interface ServerIceMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'ice';
  readonly roomCode: string;
  readonly from: string;
  readonly to: string;
  readonly candidate: IceCandidatePayload;
}

export interface ServerPeerLeftMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'peer-left';
  readonly roomCode: string;
  readonly peerId: string;
}

export interface ServerWakeAckMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'wake-ack';
  readonly roomCode: string;
  readonly doInstanceId: string;
  readonly rosterCount: number;
}

export interface ServerCompanionPairedMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'companion-paired';
  readonly roomCode: string;
  readonly companionPeerId: string;
  readonly ownerPeerId: string;
  readonly pairGen: number;
}

export interface ServerCompanionRevokedMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'companion-revoked';
  readonly roomCode: string;
  readonly pairGen: number;
  readonly reason: string;
}

export interface ServerErrorMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'error';
  readonly code: SignalingErrorCode;
  readonly message: string;
}

export interface TurnIceServer {
  readonly urls: readonly string[];
  readonly username: string;
  readonly credential: string;
}

export interface ServerTurnCredentialsMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'turn-credentials';
  readonly roomCode: string;
  readonly pairKey: string;
  readonly targetPeerId: string;
  readonly iceServers: readonly TurnIceServer[];
  readonly ttlSeconds: number;
  readonly expiresAt: number;
  readonly isRenewal: boolean;
}

export type TurnDeniedCode =
  | 'unauthorized'
  | 'direct_only'
  | 'turn_disabled'
  | 'turn_unavailable'
  | 'budget_exhausted'
  | 'budget_restricted'
  | 'meter_unavailable'
  | 'rate_limited'
  | 'renewal_not_eligible'
  | 'duplicate_request'
  | 'provider_error';

export interface ServerTurnDeniedMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'turn-denied';
  readonly roomCode: string;
  readonly targetPeerId: string;
  readonly code: TurnDeniedCode;
  readonly message: string;
}

export interface ServerKnockRequestMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'knock-request';
  readonly roomCode: string;
  readonly knockId: string;
  readonly displayName: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface ServerKnockResolvedMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'knock-resolved';
  readonly roomCode: string;
  readonly knockId: string;
  readonly status: 'approved' | 'denied' | 'expired';
}

export type ServerSignalingMessage =
  | RelayPolicyMessage
  | ServerTurnCredentialsMessage
  | ServerTurnDeniedMessage
  | ServerAuthenticatedMessage
  | ServerPresenceMessage
  | ServerKickedMessage
  | ServerKnockRequestMessage
  | ServerKnockResolvedMessage
  | ServerOfferMessage
  | ServerAnswerMessage
  | ServerIceMessage
  | ServerPeerLeftMessage
  | ServerWakeAckMessage
  | ServerCompanionPairedMessage
  | ServerCompanionRevokedMessage
  | ServerErrorMessage;

export interface CreateRoomResponse {
  readonly mode?: RoomMode;
  readonly roomCode: string;
  readonly inviteSecret: string;
  readonly expiresAt: number;
  readonly peerId: string;
  readonly role: 'host';
  readonly nickname: string;
  readonly wsTicket: string;
  readonly sessionToken: string;
}

export interface ExchangeSessionResponse {
  readonly mode?: RoomMode;
  readonly roomCode: string;
  readonly expiresAt: number;
  readonly peerId: string;
  readonly role: 'participant';
  readonly nickname: string;
  readonly wsTicket: string;
  readonly sessionToken: string;
}

export interface ReconnectSessionResponse {
  readonly mode?: RoomMode;
  readonly roomCode: string;
  readonly expiresAt: number;
  readonly peerId: string;
  readonly role: PeerRole;
  readonly nickname: string;
  readonly wsTicket: string;
}

export interface KnockRoomResponse {
  readonly knockId: string;
  readonly knockToken: string;
  readonly expiresAt: number;
}

export type KnockStatusResponse =
  | { readonly status: 'pending'; readonly expiresAt: number }
  | { readonly status: 'denied' | 'expired' }
  | {
      readonly status: 'approved';
      readonly roomCode: string;
      readonly peerId: string;
      readonly role: 'participant';
      readonly nickname: string;
      readonly mode: RoomMode;
      readonly locked: boolean;
      readonly expiresAt: number;
      readonly wsTicket: string;
      readonly sessionToken: string;
    };

export type ClientMessageParseResult =
  | { readonly ok: true; readonly message: ClientSignalingMessage }
  | { readonly ok: false; readonly code: SignalingErrorCode; readonly message: string };

const PEER_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TURN_REASONS = new Set<unknown>(['ice_failed', 'direct_timeout', 'relay_renewal']);
const TICKET_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

const FORBIDDEN_TYPES = new Set([
  'chat',
  'snapshot',
  'image',
  'pin',
  'draw',
  'pdf',
  'file',
  'message',
  'media',
  'blob',
  'chunk',
  'study-timer',
  'raise-hand',
  'watch-sync',
  'watch-queue',
  'watch-ping',
  'watch-pong',
]);

const ALLOWED_KEYS: Record<ClientSignalingMessage['type'], ReadonlySet<string>> = {
  auth: new Set(['v', 'type', 'roomCode', 'ticket']),
  offer: new Set(['v', 'type', 'roomCode', 'to', 'sdp']),
  answer: new Set(['v', 'type', 'roomCode', 'to', 'sdp']),
  ice: new Set(['v', 'type', 'roomCode', 'to', 'candidate']),
  leave: new Set(['v', 'type', 'roomCode']),
  'room-mode-set': new Set(['v','type','roomCode','mode']),
  'room-lock-set': new Set(['v', 'type', 'roomCode', 'locked']),
  'peer-kick': new Set(['v', 'type', 'roomCode', 'targetPeerId']),
  'knock-decision': new Set(['v', 'type', 'roomCode', 'knockId', 'decision']),
  'stage-set': new Set(['v','type','roomCode','active']),
  'relay-policy': new Set(['v', 'type', 'roomCode', 'policy']),
  'wake-probe': new Set(['v', 'type', 'roomCode']),
  'companion-ready': new Set(['v', 'type', 'roomCode', 'pairGen']),
  'companion-revoke': new Set(['v', 'type', 'roomCode', 'pairGen']),
  'turn-fallback-request': new Set(['v', 'type', 'roomCode', 'targetPeerId', 'reason', 'requestId']),
};

const ALLOWED_ICE_KEYS = new Set([
  'candidate',
  'sdpMid',
  'sdpMLineIndex',
  'usernameFragment',
]);

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function isValidPeerId(peerId: unknown): peerId is string {
  return typeof peerId === 'string' && PEER_ID_PATTERN.test(peerId);
}

export function isValidTicket(ticket: unknown): ticket is string {
  return typeof ticket === 'string' && TICKET_PATTERN.test(ticket);
}

export function sanitizeNickname(input: unknown, fallback = 'Student'): string {
  if (typeof input !== 'string') {
    return fallback;
  }
  const cleaned = input
    .replace(/\s+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, MAX_NICKNAME_LENGTH);
  return cleaned.length > 0 ? cleaned : fallback;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return true;
    }
  }
  return false;
}

/**
 * Parses and strictly validates a raw client WebSocket frame.
 * Never echoes rejected content in error messages.
 */
export function parseClientSignalingMessage(raw: unknown): ClientMessageParseResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'binary_not_allowed',
      message: 'Binary WebSocket frames are not permitted on signaling.',
    };
  }

  if (utf8ByteLength(raw) > MAX_SIGNALING_FRAME_BYTES) {
    return {
      ok: false,
      code: 'frame_too_large',
      message: 'Signaling frame exceeds maximum allowed size.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Signaling frame must be valid JSON.',
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      code: 'invalid_json',
      message: 'Signaling frame must be a JSON object.',
    };
  }

  if (parsed.v !== PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'unsupported_version',
      message: 'Unsupported signaling protocol version.',
    };
  }

  if (typeof parsed.type !== 'string') {
    return {
      ok: false,
      code: 'unknown_type',
      message: 'Missing signaling message type.',
    };
  }

  const normalizedType = parsed.type.toLowerCase();
  if (FORBIDDEN_TYPES.has(normalizedType)) {
    return {
      ok: false,
      code: 'forbidden_payload',
      message: 'Study content and chat payloads are not permitted on signaling.',
    };
  }

  if (
    parsed.type !== 'auth' &&
    parsed.type !== 'offer' &&
    parsed.type !== 'answer' &&
    parsed.type !== 'ice' &&
    parsed.type !== 'leave' &&
    parsed.type !== 'room-mode-set' &&
    parsed.type !== 'room-lock-set' &&
    parsed.type !== 'peer-kick' &&
    parsed.type !== 'knock-decision' &&
    parsed.type !== 'stage-set' &&
    parsed.type !== 'relay-policy' &&
    parsed.type !== 'wake-probe' &&
    parsed.type !== 'companion-ready' &&
    parsed.type !== 'companion-revoke' &&
    parsed.type !== 'turn-fallback-request'
  ) {
    return {
      ok: false,
      code: 'unknown_type',
      message: 'Unrecognized signaling message type.',
    };
  }

  // Client frames must never supply a sender identity; the server binds `from`
  // strictly from the authenticated WebSocket attachment.
  if ('from' in parsed) {
    return {
      ok: false,
      code: 'spoofed_sender',
      message: 'Client signaling messages must not specify sender identity.',
    };
  }

  if (hasUnknownKeys(parsed, ALLOWED_KEYS[parsed.type])) {
    return {
      ok: false,
      code: 'unknown_field',
      message: 'Signaling message contains unrecognized fields.',
    };
  }

  if (typeof parsed.roomCode !== 'string' || !isValidRoomCode(parsed.roomCode)) {
    return {
      ok: false,
      code: 'invalid_field',
      message: 'Invalid room code.',
    };
  }

  const roomCode = parsed.roomCode.toUpperCase();

  switch (parsed.type) {
    case 'auth': {
      if (!isValidTicket(parsed.ticket)) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid authentication ticket format.',
        };
      }
      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: 'auth',
          roomCode,
          ticket: parsed.ticket,
        },
      };
    }

    case 'leave':
      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: 'leave',
          roomCode,
        },
      };

    case 'room-mode-set':
      if (parsed.mode !== 'study' && parsed.mode !== 'hangout' && parsed.mode !== 'call') {
        return { ok: false, code: 'invalid_field', message: 'Unknown room mode.' };
      }
      return { ok: true, message: { v: 1, type: 'room-mode-set', roomCode, mode: parsed.mode } };
    case 'room-lock-set':
      if (typeof parsed.locked !== 'boolean') {
        return { ok: false, code: 'invalid_field', message: 'Invalid room lock flag.' };
      }
      return { ok: true, message: { v: 1, type: 'room-lock-set', roomCode, locked: parsed.locked } };
    case 'peer-kick':
      if (!isValidPeerId(parsed.targetPeerId)) {
        return { ok: false, code: 'invalid_field', message: 'Invalid target peer identifier.' };
      }
      return {
        ok: true,
        message: { v: 1, type: 'peer-kick', roomCode, targetPeerId: parsed.targetPeerId },
      };
    case 'knock-decision':
      if (
        !isValidPeerId(parsed.knockId) ||
        (parsed.decision !== 'approve' && parsed.decision !== 'deny')
      ) {
        return { ok: false, code: 'invalid_field', message: 'Invalid knock decision.' };
      }
      return {
        ok: true,
        message: {
          v: 1,
          type: 'knock-decision',
          roomCode,
          knockId: parsed.knockId,
          decision: parsed.decision,
        },
      };
    case 'stage-set':
      if (typeof parsed.active !== 'boolean') {
        return { ok: false, code: 'invalid_field', message: 'Invalid stage request.' };
      }
      return { ok: true, message: { v: 1, type: 'stage-set', roomCode, active: parsed.active } };
    case 'relay-policy':
      if (parsed.policy !== 'auto' && parsed.policy !== 'direct-only') {
        return { ok: false, code: 'invalid_field', message: 'Unknown relay policy.' };
      }
      return { ok: true, message: { v: 1, type: 'relay-policy', roomCode, policy: parsed.policy } };
    case 'wake-probe':
      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: 'wake-probe',
          roomCode,
        },
      };

    case 'companion-ready':
    case 'companion-revoke': {
      if (
        typeof parsed.pairGen !== 'number' ||
        !Number.isInteger(parsed.pairGen) ||
        parsed.pairGen < 1
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid pairing generation.',
        };
      }
      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: parsed.type,
          roomCode,
          pairGen: parsed.pairGen,
        },
      };
    }

    case 'turn-fallback-request': {
      if (
        !isValidPeerId(parsed.targetPeerId) ||
        !TURN_REASONS.has(parsed.reason) ||
        typeof parsed.requestId !== 'string' ||
        !REQUEST_ID_PATTERN.test(parsed.requestId)
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid relay fallback request.',
        };
      }
      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: 'turn-fallback-request',
          roomCode,
          targetPeerId: parsed.targetPeerId,
          reason: parsed.reason as TurnFallbackReason,
          requestId: parsed.requestId,
        },
      };
    }

    case 'offer':
    case 'answer': {
      if (!isValidPeerId(parsed.to)) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid target peer identifier.',
        };
      }
      if (
        typeof parsed.sdp !== 'string' ||
        parsed.sdp.length === 0 ||
        utf8ByteLength(parsed.sdp) > MAX_SDP_BYTES
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid SDP payload.',
        };
      }
      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: parsed.type,
          roomCode,
          to: parsed.to,
          sdp: parsed.sdp,
        },
      };
    }

    case 'ice': {
      if (!isValidPeerId(parsed.to)) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid target peer identifier.',
        };
      }
      if (!isPlainObject(parsed.candidate)) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid ICE candidate payload.',
        };
      }
      if (hasUnknownKeys(parsed.candidate, ALLOWED_ICE_KEYS)) {
        return {
          ok: false,
          code: 'unknown_field',
          message: 'ICE candidate contains unrecognized fields.',
        };
      }
      if (
        typeof parsed.candidate.candidate !== 'string' ||
        utf8ByteLength(parsed.candidate.candidate) > MAX_ICE_CANDIDATE_BYTES
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid ICE candidate string.',
        };
      }
      if (
        parsed.candidate.sdpMid !== undefined &&
        parsed.candidate.sdpMid !== null &&
        typeof parsed.candidate.sdpMid !== 'string'
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid ICE sdpMid.',
        };
      }
      if (
        parsed.candidate.sdpMLineIndex !== undefined &&
        parsed.candidate.sdpMLineIndex !== null &&
        (typeof parsed.candidate.sdpMLineIndex !== 'number' ||
          !Number.isInteger(parsed.candidate.sdpMLineIndex) ||
          parsed.candidate.sdpMLineIndex < 0)
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid ICE sdpMLineIndex.',
        };
      }
      if (
        parsed.candidate.usernameFragment !== undefined &&
        parsed.candidate.usernameFragment !== null &&
        typeof parsed.candidate.usernameFragment !== 'string'
      ) {
        return {
          ok: false,
          code: 'invalid_field',
          message: 'Invalid ICE usernameFragment.',
        };
      }

      const candidatePayload: IceCandidatePayload = {
        candidate: parsed.candidate.candidate,
        ...(parsed.candidate.sdpMid !== undefined ? { sdpMid: parsed.candidate.sdpMid } : {}),
        ...(parsed.candidate.sdpMLineIndex !== undefined
          ? { sdpMLineIndex: parsed.candidate.sdpMLineIndex }
          : {}),
        ...(parsed.candidate.usernameFragment !== undefined
          ? { usernameFragment: parsed.candidate.usernameFragment }
          : {}),
      };

      return {
        ok: true,
        message: {
          v: PROTOCOL_VERSION,
          type: 'ice',
          roomCode,
          to: parsed.to,
          candidate: candidatePayload,
        },
      };
    }
  }
}

/**
 * Parses a JSON server signaling message on the client side.
 */
export function parseServerSignalingMessage(raw: string): ServerSignalingMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.v !== PROTOCOL_VERSION || typeof parsed.type !== 'string') {
    return null;
  }
  switch (parsed.type) {
    case 'relay-policy':
      return parsed.policy === 'auto' || parsed.policy === 'direct-only'
        ? parsed as unknown as RelayPolicyMessage : null;
    case 'authenticated':
    case 'presence':
    case 'kicked':
    case 'knock-request':
    case 'knock-resolved':
    case 'offer':
    case 'answer':
    case 'ice':
    case 'peer-left':
    case 'wake-ack':
    case 'companion-paired':
    case 'companion-revoked':
    case 'turn-credentials':
    case 'turn-denied':
    case 'error':
      return parsed as unknown as ServerSignalingMessage;
    default:
      return null;
  }
}
