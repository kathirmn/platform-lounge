import type { DisplayRotation, Point2D } from './coords.js';

export const INK_PROTOCOL_VERSION = 1 as const;
export const INK_CHANNEL_LABEL = 'study-ink';
export const POINTER_CHANNEL_LABEL = 'study-pointer';
export const MAX_STROKE_POINTS = 2000;

export type InkTool = 'pointer' | 'pen' | 'highlighter';
export type DrawableInkTool = 'pen' | 'highlighter';

export interface SharedPageMeta {
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly width: number;
  readonly height: number;
  readonly orientation: DisplayRotation;
}

export interface InkStroke {
  readonly strokeId: string;
  readonly authorPeerId: string;
  readonly tool: DrawableInkTool;
  readonly color: string;
  readonly widthNorm: number;
  readonly points: readonly Point2D[];
  readonly createdAt: number;
}

export interface PageActiveMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'page-active';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly width: number;
  readonly height: number;
  readonly orientation: DisplayRotation;
}

export interface StrokeCommitMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'stroke-commit';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly stroke: InkStroke;
}

export interface StrokeUndoMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'stroke-undo';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly strokeId: string;
  readonly authorPeerId: string;
}

export interface PointerMoveMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'pointer-move';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly peerId: string;
  readonly nickname: string;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  readonly ts: number;
}

export interface PointerClearMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'pointer-clear';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly peerId: string;
}

export type InkChannelMessage =
  | PageActiveMessage
  | StrokeCommitMessage
  | StrokeUndoMessage
  | PointerMoveMessage
  | PointerClearMessage;

export interface CompanionStrokeDraft {
  readonly strokeId: string;
  readonly tool: DrawableInkTool;
  readonly color: string;
  readonly widthNorm: number;
  readonly points: readonly Point2D[];
  readonly createdAt: number;
}

export interface CompanionStrokeCommitMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'companion-stroke-commit';
  readonly pairGen: number;
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly stroke: CompanionStrokeDraft;
}

export interface CompanionStrokeUndoMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'companion-stroke-undo';
  readonly pairGen: number;
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly strokeId: string;
}

export interface CompanionPointerMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'companion-pointer';
  readonly pairGen: number;
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly x: number;
  readonly y: number;
  readonly color: string;
}

export interface CompanionInkSyncMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'companion-ink-sync';
  readonly pairGen: number;
  readonly page: SharedPageMeta;
  readonly strokes: readonly InkStroke[];
  readonly inkLocked?: boolean;
}

export type CompanionSketchMessage =
  | CompanionStrokeCommitMessage
  | CompanionStrokeUndoMessage
  | CompanionPointerMessage
  | CompanionInkSyncMessage;

const ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const VALID_ORIENTATIONS = new Set<number>([0, 90, 180, 270]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isUnitCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

function isValidPoints(points: unknown): points is Point2D[] {
  if (!Array.isArray(points) || points.length === 0 || points.length > MAX_STROKE_POINTS) {
    return false;
  }
  for (const pt of points) {
    if (!isPlainObject(pt) || !isUnitCoord(pt.x) || !isUnitCoord(pt.y)) {
      return false;
    }
  }
  return true;
}

function isValidStrokeDraft(raw: unknown): raw is CompanionStrokeDraft {
  if (!isPlainObject(raw)) {
    return false;
  }
  if (typeof raw.strokeId !== 'string' || !ID_RE.test(raw.strokeId)) {
    return false;
  }
  if (raw.tool !== 'pen' && raw.tool !== 'highlighter') {
    return false;
  }
  if (typeof raw.color !== 'string' || !HEX_COLOR_RE.test(raw.color)) {
    return false;
  }
  if (
    typeof raw.widthNorm !== 'number' ||
    !Number.isFinite(raw.widthNorm) ||
    raw.widthNorm <= 0 ||
    raw.widthNorm > 0.1
  ) {
    return false;
  }
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) {
    return false;
  }
  return isValidPoints(raw.points);
}

export function parseInkMessage(raw: string): InkChannelMessage | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(obj) || obj.v !== INK_PROTOCOL_VERSION || typeof obj.type !== 'string') {
    return null;
  }
  if (
    typeof obj.roomEpoch !== 'string' ||
    !ID_RE.test(obj.roomEpoch) ||
    typeof obj.pageId !== 'string' ||
    !ID_RE.test(obj.pageId) ||
    typeof obj.pageRevision !== 'number' ||
    !Number.isInteger(obj.pageRevision) ||
    obj.pageRevision < 1
  ) {
    return null;
  }

  switch (obj.type) {
    case 'page-active': {
      if (
        typeof obj.width !== 'number' ||
        obj.width <= 0 ||
        typeof obj.height !== 'number' ||
        obj.height <= 0 ||
        typeof obj.orientation !== 'number' ||
        !VALID_ORIENTATIONS.has(obj.orientation)
      ) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'page-active',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        width: obj.width,
        height: obj.height,
        orientation: obj.orientation as DisplayRotation,
      };
    }

    case 'stroke-commit': {
      if (!isPlainObject(obj.stroke) || !isValidStrokeDraft(obj.stroke)) {
        return null;
      }
      const authorPeerId = obj.stroke.authorPeerId;
      if (typeof authorPeerId !== 'string' || !ID_RE.test(authorPeerId)) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'stroke-commit',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        stroke: {
          strokeId: obj.stroke.strokeId,
          authorPeerId,
          tool: obj.stroke.tool,
          color: obj.stroke.color,
          widthNorm: obj.stroke.widthNorm,
          points: obj.stroke.points,
          createdAt: obj.stroke.createdAt,
        },
      };
    }

    case 'stroke-undo': {
      if (
        typeof obj.strokeId !== 'string' ||
        !ID_RE.test(obj.strokeId) ||
        typeof obj.authorPeerId !== 'string' ||
        !ID_RE.test(obj.authorPeerId)
      ) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'stroke-undo',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        strokeId: obj.strokeId,
        authorPeerId: obj.authorPeerId,
      };
    }

    case 'pointer-move': {
      if (
        typeof obj.peerId !== 'string' ||
        !ID_RE.test(obj.peerId) ||
        typeof obj.nickname !== 'string' ||
        !isUnitCoord(obj.x) ||
        !isUnitCoord(obj.y) ||
        typeof obj.color !== 'string' ||
        !HEX_COLOR_RE.test(obj.color) ||
        typeof obj.ts !== 'number'
      ) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'pointer-move',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        peerId: obj.peerId,
        nickname: obj.nickname.slice(0, 32),
        x: obj.x,
        y: obj.y,
        color: obj.color,
        ts: obj.ts,
      };
    }

    case 'pointer-clear': {
      if (typeof obj.peerId !== 'string' || !ID_RE.test(obj.peerId)) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'pointer-clear',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        peerId: obj.peerId,
      };
    }

    default:
      return null;
  }
}

export function parseCompanionSketchMessage(raw: string): CompanionSketchMessage | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !isPlainObject(obj) ||
    obj.v !== INK_PROTOCOL_VERSION ||
    typeof obj.type !== 'string' ||
    typeof obj.pairGen !== 'number' ||
    !Number.isInteger(obj.pairGen) ||
    obj.pairGen < 1
  ) {
    return null;
  }

  if (obj.type === 'companion-ink-sync') {
    if (!isPlainObject(obj.page) || !Array.isArray(obj.strokes)) {
      return null;
    }
    return obj as unknown as CompanionInkSyncMessage;
  }

  if (
    typeof obj.roomEpoch !== 'string' ||
    !ID_RE.test(obj.roomEpoch) ||
    typeof obj.pageId !== 'string' ||
    !ID_RE.test(obj.pageId) ||
    typeof obj.pageRevision !== 'number' ||
    !Number.isInteger(obj.pageRevision) ||
    obj.pageRevision < 1
  ) {
    return null;
  }

  if (obj.type === 'companion-stroke-commit') {
    if (!isValidStrokeDraft(obj.stroke)) {
      return null;
    }
    return {
      v: INK_PROTOCOL_VERSION,
      type: 'companion-stroke-commit',
      pairGen: obj.pairGen,
      roomEpoch: obj.roomEpoch,
      pageId: obj.pageId,
      pageRevision: obj.pageRevision,
      stroke: obj.stroke,
    };
  }

  if (obj.type === 'companion-stroke-undo') {
    if (typeof obj.strokeId !== 'string' || !ID_RE.test(obj.strokeId)) {
      return null;
    }
    return {
      v: INK_PROTOCOL_VERSION,
      type: 'companion-stroke-undo',
      pairGen: obj.pairGen,
      roomEpoch: obj.roomEpoch,
      pageId: obj.pageId,
      pageRevision: obj.pageRevision,
      strokeId: obj.strokeId,
    };
  }

  if (obj.type === 'companion-pointer') {
    if (
      !isUnitCoord(obj.x) ||
      !isUnitCoord(obj.y) ||
      typeof obj.color !== 'string' ||
      !HEX_COLOR_RE.test(obj.color)
    ) {
      return null;
    }
    return {
      v: INK_PROTOCOL_VERSION,
      type: 'companion-pointer',
      pairGen: obj.pairGen,
      roomEpoch: obj.roomEpoch,
      pageId: obj.pageId,
      pageRevision: obj.pageRevision,
      x: obj.x,
      y: obj.y,
      color: obj.color,
    };
  }

  return null;
}

/**
 * Owner-side validator & relay stamper:
 * Validates a companion stroke against expected `pairGen` and active page revision,
 * then stamps it strictly under the owner's own `peerId` so the phone never exposes
 * a second room identity.
 */
export function validateAndStampCompanionStroke(
  msg: CompanionStrokeCommitMessage,
  expectedPairGen: number,
  ownerPeerId: string,
  activePage: SharedPageMeta | null
): StrokeCommitMessage | null {
  if (!activePage || msg.pairGen !== expectedPairGen) {
    return null;
  }
  if (
    msg.roomEpoch !== activePage.roomEpoch ||
    msg.pageId !== activePage.pageId ||
    msg.pageRevision !== activePage.pageRevision
  ) {
    return null;
  }
  if (!isValidStrokeDraft(msg.stroke)) {
    return null;
  }
  return {
    v: INK_PROTOCOL_VERSION,
    type: 'stroke-commit',
    roomEpoch: activePage.roomEpoch,
    pageId: activePage.pageId,
    pageRevision: activePage.pageRevision,
    stroke: {
      ...msg.stroke,
      authorPeerId: ownerPeerId,
    },
  };
}
