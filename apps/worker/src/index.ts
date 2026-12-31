import { hasQuerySecret, isValidRoomCode } from '@platform-lounge/protocol';
import { BUILD_ID, BUILD_PHASE } from './buildInfo.js';
import { BudgetDurableObject } from './budget/BudgetDurableObject.js';
import { isTurnConfigured, turnProviderName, type TurnEnv } from './turn/provider.js';
import { generateRoomCode } from './room/crypto.js';
import { RoomDurableObject } from './room/RoomDurableObject.js';

export { BudgetDurableObject, RoomDurableObject };

export interface Env extends TurnEnv {
  BUDGET: DurableObjectNamespace;
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace;
}

const API_ROOM_SESSION_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/session$/;
const API_ROOM_RECONNECT_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/reconnect$/;
const API_ROOM_KNOCK_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/knock$/;
const API_ROOM_KNOCK_STATUS_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/knock\/status$/;
const API_ROOM_WS_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/ws$/;
const API_COMPANION_PAIR_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/companion\/pair$/;
const API_COMPANION_REDEEM_RE = /^\/api\/rooms\/([A-Za-z0-9]{4,16})\/companion\/redeem$/;

function apiJson(body: unknown, status = 200): Response {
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

function apiError(code: string, status: number): Response {
  return apiJson({ error: code }, status);
}

// Keep in step with apps/web/public/_headers.
const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: https:; connect-src 'self' blob: data:; frame-src blob: https://www.youtube-nocookie.com; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const PERMISSIONS_POLICY = 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()';

// Best effort, per isolate and never persisted: slows room-code guessing on the preview route.
const PREVIEW_LIMIT = 60;
const previewHits = new Map<string, { count: number; resetAt: number }>();

function previewAllowed(client: string, now: number): boolean {
  if (previewHits.size > 1000) {
    for (const [key, hit] of previewHits) if (now >= hit.resetAt) previewHits.delete(key);
  }
  const entry = previewHits.get(client);
  if (!entry || now >= entry.resetAt) {
    previewHits.set(client, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  entry.count += 1;
  return entry.count <= PREVIEW_LIMIT;
}

function withPrivacyHeaders(response: Response): Response {
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', PERMISSIONS_POLICY);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Phase 8B Cloudflare Worker entrypoint.
 *
 * Routes `/api/health` and `/api/rooms*` (including companion pairing/redemption
 * and room-code waiting-room knocks) to per-room SQLite-backed Durable Objects
 * for WebSocket signaling, and serves built SPA static assets for all other routes.
 * Never logs invite/pairing/knock secrets, tickets, or raw client IP addresses.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return apiJson({
          ok: true,
          phase: BUILD_PHASE,
          buildId: BUILD_ID,
          turnProvider: turnProviderName(env),
          turnConfigured: isTurnConfigured(env),
        });
      }

      // Reject any attempt to pass invite/pairing/knock secrets or tickets via URL query params.
      if (hasQuerySecret(url)) {
        return apiError('secret_in_query_forbidden', 400);
      }

      if (url.pathname === '/api/rooms' && request.method === 'POST') {
        let nickname: unknown;
        let mode: unknown;
        const raw = await request.text();
        if (raw.trim()) {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              return apiError('invalid_json', 400);
            }
            ({ mode, nickname } = parsed as { nickname?: unknown; mode?: unknown });
          } catch {
            return apiError('invalid_json', 400);
          }
        }

        // Retry room code generation up to 3 times on rare collision.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const roomCode = generateRoomCode(6);
          const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
          const response = await stub.fetch('https://room.internal/internal/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roomCode, nickname, mode }),
          });
          if (response.status !== 409) {
            return withPrivacyHeaders(response);
          }
        }
        return apiError('room_allocation_failed', 503);
      }

      const preview = /^[/]api[/]rooms[/]([^/]+)[/]mode$/.exec(url.pathname);
      if (preview && request.method === 'GET') {
        if (!isValidRoomCode(preview[1]!.toUpperCase())) {
          return apiError('invalid_room_code', 400);
        }
        if (!previewAllowed(request.headers.get('cf-connecting-ip') ?? 'local', Date.now())) {
          return apiError('rate_limited', 429);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(preview[1]!.toUpperCase()));
        return withPrivacyHeaders(await stub.fetch('https://room.internal/internal/mode'));
      }
      const sessionMatch = API_ROOM_SESSION_RE.exec(url.pathname);
      if (sessionMatch && request.method === 'POST') {
        const roomCode = (sessionMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const response = await stub.fetch('https://room.internal/internal/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request.body,
        });
        return withPrivacyHeaders(response);
      }

      const reconnectMatch = API_ROOM_RECONNECT_RE.exec(url.pathname);
      if (reconnectMatch && request.method === 'POST') {
        const roomCode = (reconnectMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const response = await stub.fetch('https://room.internal/internal/reconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request.body,
        });
        return withPrivacyHeaders(response);
      }

      const knockMatch = API_ROOM_KNOCK_RE.exec(url.pathname);
      if (knockMatch && request.method === 'POST') {
        const roomCode = (knockMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const response = await stub.fetch('https://room.internal/internal/knock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request.body,
        });
        return withPrivacyHeaders(response);
      }

      const knockStatusMatch = API_ROOM_KNOCK_STATUS_RE.exec(url.pathname);
      if (knockStatusMatch && request.method === 'POST') {
        const roomCode = (knockStatusMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const response = await stub.fetch('https://room.internal/internal/knock/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request.body,
        });
        return withPrivacyHeaders(response);
      }

      const pairMatch = API_COMPANION_PAIR_RE.exec(url.pathname);
      if (pairMatch && request.method === 'POST') {
        const roomCode = (pairMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const response = await stub.fetch('https://room.internal/internal/companion/pair', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request.body,
        });
        return withPrivacyHeaders(response);
      }

      const redeemMatch = API_COMPANION_REDEEM_RE.exec(url.pathname);
      if (redeemMatch && request.method === 'POST') {
        const roomCode = (redeemMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const response = await stub.fetch('https://room.internal/internal/companion/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request.body,
        });
        return withPrivacyHeaders(response);
      }

      const wsMatch = API_ROOM_WS_RE.exec(url.pathname);
      if (wsMatch && request.method === 'GET') {
        const roomCode = (wsMatch[1] ?? '').toUpperCase();
        if (!isValidRoomCode(roomCode)) {
          return apiError('invalid_room_code', 400);
        }
        const stub = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        return stub.fetch('https://room.internal/internal/ws', {
          method: 'GET',
          headers: request.headers,
        });
      }

      return apiError('not_found', 404);
    }

    const assetResponse = await env.ASSETS.fetch(request);
    return withPrivacyHeaders(assetResponse);
  },
} satisfies ExportedHandler<Env>;
