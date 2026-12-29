import {
  hasQuerySecret,
  isValidFragmentSecret,
  isValidRoomCode,
} from './invite.js';
import { PROTOCOL_VERSION } from './signaling.js';

export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const MAX_COMPANIONS_PER_ROOM = 1;
export const COMPANION_CONTROL_CHANNEL_LABEL = 'companion-control';
export const COMPANION_TRANSFER_CHANNEL_LABEL = 'companion-transfer';
export const SEEN_REQ_IDS_LIMIT = 200;

export type CameraRotationDegrees = 0 | 90 | 180 | 270;
export type CompanionMode = 'camera' | 'sketch';
export type CompanionCommandStatus = 'applied' | 'unsupported' | 'unconfirmed' | 'failed';

export interface ZoomRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export interface CameraCapabilities {
  readonly torch: boolean;
  readonly zoom: ZoomRange | null;
  readonly focusMode?: readonly string[];
  readonly exposureMode?: readonly string[];
}

export interface CameraSettingsSnapshot {
  readonly torch?: boolean;
  readonly zoom?: number;
  readonly rotation: CameraRotationDegrees;
  readonly paused: boolean;
  readonly mode?: CompanionMode;
}

export interface CompanionFrameStub {
  readonly width: number;
  readonly height: number;
  readonly timestamp: number;
}

export interface CompanionPairResponse {
  readonly roomCode: string;
  readonly ownerPeerId: string;
  readonly pairGen: number;
  readonly pairingSecret: string;
  readonly expiresAt: number;
}

export interface CompanionRedeemResponse {
  readonly roomCode: string;
  readonly ownerPeerId: string;
  readonly ownerNickname: string;
  readonly companionPeerId: string;
  readonly pairGen: number;
  readonly wsTicket: string;
  readonly expiresAt: number;
}

export interface CompanionCapabilitiesMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'capabilities';
  readonly pairGen: number;
  readonly capabilities: CameraCapabilities;
  readonly settings: CameraSettingsSnapshot;
}

export interface CompanionStateMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'companion-state';
  readonly pairGen: number;
  readonly paused: boolean;
  readonly settings: CameraSettingsSnapshot;
}

export type CompanionCommandMessage =
  | {
      readonly v: typeof PROTOCOL_VERSION;
      readonly type: 'command';
      readonly reqId: string;
      readonly pairGen: number;
      readonly action: 'setTorch';
      readonly enabled: boolean;
    }
  | {
      readonly v: typeof PROTOCOL_VERSION;
      readonly type: 'command';
      readonly reqId: string;
      readonly pairGen: number;
      readonly action: 'setZoom';
      readonly value: number;
    }
  | {
      readonly v: typeof PROTOCOL_VERSION;
      readonly type: 'command';
      readonly reqId: string;
      readonly pairGen: number;
      readonly action: 'setRotation';
      readonly degrees: CameraRotationDegrees;
    }
  | {
      readonly v: typeof PROTOCOL_VERSION;
      readonly type: 'command';
      readonly reqId: string;
      readonly pairGen: number;
      readonly action: 'shutter';
    }
  | {
      readonly v: typeof PROTOCOL_VERSION;
      readonly type: 'command';
      readonly reqId: string;
      readonly pairGen: number;
      readonly action: 'setMode';
      readonly mode: CompanionMode;
    };

export interface CompanionCommandResultMessage {
  readonly v: typeof PROTOCOL_VERSION;
  readonly type: 'command-result';
  readonly reqId: string;
  readonly pairGen: number;
  readonly action: CompanionCommandMessage['action'] | 'unknown';
  readonly status: CompanionCommandStatus;
  readonly settings: CameraSettingsSnapshot;
  readonly reason?: string;
  readonly frameStub?: CompanionFrameStub;
}

export type CompanionControlMessage =
  | CompanionCapabilitiesMessage
  | CompanionStateMessage
  | CompanionCommandMessage
  | CompanionCommandResultMessage;

export type PairingUrlErrorReason =
  | 'invalid_url'
  | 'not_pairing_path'
  | 'invalid_room_code'
  | 'secret_in_path'
  | 'secret_in_query'
  | 'missing_fragment'
  | 'invalid_fragment';

export type ParsedPairingUrl =
  | {
      readonly ok: true;
      readonly roomCode: string;
      readonly pairingSecret: string;
      readonly canonicalUrl: string;
    }
  | {
      readonly ok: false;
      readonly reason: PairingUrlErrorReason;
      readonly roomCode?: string;
    };

export type CompanionCommandParseResult =
  | { readonly ok: true; readonly command: CompanionCommandMessage }
  | { readonly ok: false; readonly reason: string; readonly reqId?: string };

const REQ_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
const VALID_ROTATIONS = new Set<number>([0, 90, 180, 270]);

export function isValidRotation(value: unknown): value is CameraRotationDegrees {
  return typeof value === 'number' && VALID_ROTATIONS.has(value);
}

export function isValidPairGen(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

export function isValidReqId(value: unknown): value is string {
  return typeof value === 'string' && REQ_ID_PATTERN.test(value);
}

export function createPairingUrl(origin: string, roomCode: string, pairingSecret: string): string {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!isValidRoomCode(normalizedCode)) {
    throw new Error('Invalid room code for pairing URL.');
  }
  if (!isValidFragmentSecret(pairingSecret) || pairingSecret.length < 22) {
    throw new Error('Pairing secret must provide at least 128 bits of entropy.');
  }
  return `${new URL(origin).origin}/pair/${normalizedCode}#${pairingSecret}`;
}

/**
 * Parses and validates `/pair/:code#<pairingSecret>`, enforcing that the pairing
 * secret appears strictly in the `#fragment` and never in query params or path.
 */
export function parsePairingUrl(
  rawUrl: string,
  baseOrigin = 'https://example.invalid'
): ParsedPairingUrl {
  let url: URL;
  try {
    url = new URL(rawUrl, baseOrigin);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0 || segments[0] !== 'pair') {
    return { ok: false, reason: 'not_pairing_path' };
  }

  const rawCode = segments[1] ?? '';
  if (!isValidRoomCode(rawCode)) {
    return { ok: false, reason: 'invalid_room_code' };
  }
  const roomCode = rawCode.toUpperCase();

  if (segments.length > 2) {
    return { ok: false, reason: 'secret_in_path', roomCode };
  }

  const rawFragment = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
  if (hasQuerySecret(url) || (url.search.length > 0 && rawFragment.length === 0)) {
    return { ok: false, reason: 'secret_in_query', roomCode };
  }

  if (rawFragment.length === 0) {
    return { ok: false, reason: 'missing_fragment', roomCode };
  }

  if (!isValidFragmentSecret(rawFragment) || rawFragment.length < 22) {
    return { ok: false, reason: 'invalid_fragment', roomCode };
  }

  return {
    ok: true,
    roomCode,
    pairingSecret: rawFragment,
    canonicalUrl: `${url.origin}/pair/${roomCode}#${rawFragment}`,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ALLOWED_COMMAND_KEYS: Record<CompanionCommandMessage['action'], ReadonlySet<string>> = {
  setTorch: new Set(['v', 'type', 'reqId', 'pairGen', 'action', 'enabled']),
  setZoom: new Set(['v', 'type', 'reqId', 'pairGen', 'action', 'value']),
  setRotation: new Set(['v', 'type', 'reqId', 'pairGen', 'action', 'degrees']),
  shutter: new Set(['v', 'type', 'reqId', 'pairGen', 'action']),
  setMode: new Set(['v', 'type', 'reqId', 'pairGen', 'action', 'mode']),
};

/**
 * Strictly validates an incoming owner-to-phone companion control command.
 */
export function parseCompanionCommand(raw: unknown): CompanionCommandParseResult {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { ok: false, reason: 'invalid_json' };
    }
  }

  if (!isPlainObject(obj)) {
    return { ok: false, reason: 'invalid_object' };
  }

  const reqId = typeof obj.reqId === 'string' ? obj.reqId : undefined;

  if (obj.v !== PROTOCOL_VERSION) {
    return { ok: false, reason: 'unsupported_version', reqId };
  }
  if (obj.type !== 'command') {
    return { ok: false, reason: 'invalid_type', reqId };
  }
  if (!isValidReqId(obj.reqId)) {
    return { ok: false, reason: 'invalid_req_id', reqId };
  }
  if (!isValidPairGen(obj.pairGen)) {
    return { ok: false, reason: 'invalid_pair_gen', reqId: obj.reqId };
  }

  const action = obj.action;
  if (
    action !== 'setTorch' &&
    action !== 'setZoom' &&
    action !== 'setRotation' &&
    action !== 'shutter' &&
    action !== 'setMode'
  ) {
    return { ok: false, reason: 'unknown_action', reqId: obj.reqId };
  }

  const allowed = ALLOWED_COMMAND_KEYS[action];
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return { ok: false, reason: 'unknown_field', reqId: obj.reqId };
    }
  }

  switch (action) {
    case 'setTorch':
      if (typeof obj.enabled !== 'boolean') {
        return { ok: false, reason: 'invalid_enabled', reqId: obj.reqId };
      }
      return {
        ok: true,
        command: {
          v: PROTOCOL_VERSION,
          type: 'command',
          reqId: obj.reqId,
          pairGen: obj.pairGen,
          action: 'setTorch',
          enabled: obj.enabled,
        },
      };

    case 'setZoom':
      if (typeof obj.value !== 'number' || !Number.isFinite(obj.value)) {
        return { ok: false, reason: 'invalid_zoom_value', reqId: obj.reqId };
      }
      return {
        ok: true,
        command: {
          v: PROTOCOL_VERSION,
          type: 'command',
          reqId: obj.reqId,
          pairGen: obj.pairGen,
          action: 'setZoom',
          value: obj.value,
        },
      };

    case 'setRotation':
      if (!isValidRotation(obj.degrees)) {
        return { ok: false, reason: 'invalid_rotation', reqId: obj.reqId };
      }
      return {
        ok: true,
        command: {
          v: PROTOCOL_VERSION,
          type: 'command',
          reqId: obj.reqId,
          pairGen: obj.pairGen,
          action: 'setRotation',
          degrees: obj.degrees,
        },
      };

    case 'shutter':
      return {
        ok: true,
        command: {
          v: PROTOCOL_VERSION,
          type: 'command',
          reqId: obj.reqId,
          pairGen: obj.pairGen,
          action: 'shutter',
        },
      };

    case 'setMode':
      if (obj.mode !== 'camera' && obj.mode !== 'sketch') {
        return { ok: false, reason: 'invalid_mode', reqId: obj.reqId };
      }
      return {
        ok: true,
        command: {
          v: PROTOCOL_VERSION,
          type: 'command',
          reqId: obj.reqId,
          pairGen: obj.pairGen,
          action: 'setMode',
          mode: obj.mode,
        },
      };
  }
}

export function parseCompanionControlMessage(raw: string): CompanionControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.v !== PROTOCOL_VERSION || typeof parsed.type !== 'string') {
    return null;
  }
  if (parsed.type === 'command') {
    const res = parseCompanionCommand(parsed);
    return res.ok ? res.command : null;
  }
  if (
    parsed.type === 'capabilities' ||
    parsed.type === 'companion-state' ||
    parsed.type === 'command-result'
  ) {
    return parsed as unknown as CompanionControlMessage;
  }
  return null;
}

/**
 * Bounded FIFO tracker for seen command request IDs to guarantee idempotency
 * and prevent duplicate shutters from firing twice.
 */
export class BoundedReqIdSet {
  private readonly maxSize: number;
  private readonly seen = new Set<string>();

  constructor(maxSize = SEEN_REQ_IDS_LIMIT) {
    this.maxSize = maxSize;
  }

  public has(reqId: string): boolean {
    return this.seen.has(reqId);
  }

  public add(reqId: string): void {
    if (this.seen.has(reqId)) {
      return;
    }
    this.seen.add(reqId);
    if (this.seen.size > this.maxSize) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) {
        this.seen.delete(oldest);
      }
    }
  }

  public clear(): void {
    this.seen.clear();
  }

  public get size(): number {
    return this.seen.size;
  }
}
