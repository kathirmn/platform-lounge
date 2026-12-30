export const WATCH_PROTOCOL_VERSION = 1 as const;
export const WATCH_DATA_CHANNEL_LABEL = 'hangout-watch' as const;
export const MAX_WATCH_QUEUE_ITEMS = 25;
export const MAX_WATCH_TITLE_LENGTH = 140;

export type WatchSourceType = 'youtube' | 'direct-url' | 'local-stream';
export type WatchControllerMode = 'host-only' | 'everyone';

export interface WatchSyncMessage {
  readonly v: typeof WATCH_PROTOCOL_VERSION;
  readonly type: 'watch-sync';
  readonly seq: number;
  readonly sourceType: WatchSourceType;
  readonly sourceId: string;
  readonly title: string;
  readonly playing: boolean;
  readonly anchorMediaSec: number;
  readonly anchorServerEpochMs: number;
  readonly playbackRate: number;
  readonly controllerMode: WatchControllerMode;
}

export interface WatchQueueItem {
  readonly id: string;
  readonly sourceType: 'youtube' | 'direct-url';
  readonly sourceId: string;
  readonly title: string;
}

export interface WatchQueueMessage {
  readonly v: typeof WATCH_PROTOCOL_VERSION;
  readonly type: 'watch-queue';
  readonly seq: number;
  readonly items: readonly WatchQueueItem[];
}

export interface WatchPingMessage {
  readonly v: typeof WATCH_PROTOCOL_VERSION;
  readonly type: 'watch-ping';
  readonly pingId: string;
  readonly sentAt: number;
}

export interface WatchPongMessage {
  readonly v: typeof WATCH_PROTOCOL_VERSION;
  readonly type: 'watch-pong';
  readonly pingId: string;
  readonly sentAt: number;
  readonly responderNow: number;
}

export type WatchDataMessage =
  | WatchSyncMessage
  | WatchQueueMessage
  | WatchPingMessage
  | WatchPongMessage;

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Extracts a strict 11-character YouTube video ID from standard YouTube URLs.
 * Rejects non-YouTube hosts, javascript:/data: schemes, and malformed IDs.
 */
export function parseYouTubeVideoId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 512) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let candidate: string | null = null;

  if (host === 'youtu.be') {
    const seg = url.pathname.split('/').filter(Boolean)[0] ?? '';
    candidate = seg;
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') {
      candidate = url.searchParams.get('v');
    } else {
      const parts = url.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
        candidate = parts[1];
      }
    }
  } else {
    return null;
  }

  if (!candidate || !YOUTUBE_ID_RE.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Checks whether a direct video URL is safe to load into a native HTML5 <video> element.
 * Allows https:, blob:, and local http://127.0.0.1 / http://localhost for local E2E testing.
 */
export function isSafeDirectVideoUrl(rawInput: string): boolean {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith('blob:')) {
    return trimmed.length > 5 && !/\s/.test(trimmed);
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  if (
    url.protocol === 'http:' &&
    (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  ) {
    return true;
  }
  return false;
}

export function sanitizeWatchTitle(input: unknown, fallback = 'Watch Together'): string {
  if (typeof input !== 'string') return fallback;
  const clean = input.replace(/\s+/g, ' ').trim().slice(0, MAX_WATCH_TITLE_LENGTH);
  return clean.length > 0 ? clean : fallback;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseWatchMessage(raw: unknown): WatchDataMessage | null {
  if (typeof raw !== 'string' || raw.length > 16 * 1024) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || parsed.v !== WATCH_PROTOCOL_VERSION || typeof parsed.type !== 'string') {
    return null;
  }

  switch (parsed.type) {
    case 'watch-sync': {
      const sourceType = parsed.sourceType;
      if (sourceType !== 'youtube' && sourceType !== 'direct-url' && sourceType !== 'local-stream') {
        return null;
      }
      if (typeof parsed.sourceId !== 'string' || parsed.sourceId.length > 2048) {
        return null;
      }
      if (sourceType === 'youtube' && !YOUTUBE_ID_RE.test(parsed.sourceId)) {
        return null;
      }
      if (sourceType === 'direct-url' && parsed.sourceId.length > 0 && !isSafeDirectVideoUrl(parsed.sourceId)) {
        return null;
      }
      const seq = parsed.seq;
      const anchorMediaSec = parsed.anchorMediaSec;
      const anchorServerEpochMs = parsed.anchorServerEpochMs;
      const playbackRate = parsed.playbackRate;
      const controllerMode = parsed.controllerMode;
      if (
        typeof seq !== 'number' ||
        !Number.isSafeInteger(seq) ||
        seq < 0 ||
        typeof parsed.playing !== 'boolean' ||
        typeof anchorMediaSec !== 'number' ||
        !Number.isFinite(anchorMediaSec) ||
        anchorMediaSec < 0 ||
        typeof anchorServerEpochMs !== 'number' ||
        !Number.isFinite(anchorServerEpochMs) ||
        anchorServerEpochMs < 0 ||
        typeof playbackRate !== 'number' ||
        !Number.isFinite(playbackRate) ||
        playbackRate < 0.25 ||
        playbackRate > 4 ||
        (controllerMode !== 'host-only' && controllerMode !== 'everyone')
      ) {
        return null;
      }
      return {
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-sync',
        seq,
        sourceType,
        sourceId: parsed.sourceId,
        title: sanitizeWatchTitle(parsed.title),
        playing: parsed.playing,
        anchorMediaSec,
        anchorServerEpochMs,
        playbackRate,
        controllerMode,
      };
    }

    case 'watch-queue': {
      if (
        typeof parsed.seq !== 'number' ||
        !Number.isSafeInteger(parsed.seq) ||
        parsed.seq < 0 ||
        !Array.isArray(parsed.items) ||
        parsed.items.length > MAX_WATCH_QUEUE_ITEMS
      ) {
        return null;
      }
      const items: WatchQueueItem[] = [];
      for (const item of parsed.items) {
        if (!isPlainObject(item)) return null;
        if (typeof item.id !== 'string' || !SAFE_ID_RE.test(item.id)) return null;
        if (item.sourceType !== 'youtube' && item.sourceType !== 'direct-url') return null;
        if (typeof item.sourceId !== 'string') return null;
        if (item.sourceType === 'youtube' && !YOUTUBE_ID_RE.test(item.sourceId)) return null;
        if (item.sourceType === 'direct-url' && !isSafeDirectVideoUrl(item.sourceId)) return null;
        items.push({
          id: item.id,
          sourceType: item.sourceType,
          sourceId: item.sourceId,
          title: sanitizeWatchTitle(item.title, item.sourceType === 'youtube' ? 'YouTube video' : 'Web video'),
        });
      }
      return {
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-queue',
        seq: parsed.seq,
        items,
      };
    }

    case 'watch-ping': {
      if (
        typeof parsed.pingId !== 'string' ||
        !SAFE_ID_RE.test(parsed.pingId) ||
        typeof parsed.sentAt !== 'number' ||
        !Number.isFinite(parsed.sentAt) ||
        parsed.sentAt < 0
      ) {
        return null;
      }
      return {
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-ping',
        pingId: parsed.pingId,
        sentAt: parsed.sentAt,
      };
    }

    case 'watch-pong': {
      if (
        typeof parsed.pingId !== 'string' ||
        !SAFE_ID_RE.test(parsed.pingId) ||
        typeof parsed.sentAt !== 'number' ||
        !Number.isFinite(parsed.sentAt) ||
        parsed.sentAt < 0 ||
        typeof parsed.responderNow !== 'number' ||
        !Number.isFinite(parsed.responderNow) ||
        parsed.responderNow < 0
      ) {
        return null;
      }
      return {
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-pong',
        pingId: parsed.pingId,
        sentAt: parsed.sentAt,
        responderNow: parsed.responderNow,
      };
    }

    default:
      return null;
  }
}
