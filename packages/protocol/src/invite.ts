export type InviteErrorReason =
  | 'invalid_url'
  | 'not_invite_path'
  | 'invalid_room_code'
  | 'secret_in_path'
  | 'secret_in_query'
  | 'missing_fragment'
  | 'invalid_fragment';

export interface ParsedInviteSuccess {
  readonly ok: true;
  readonly roomCode: string;
  readonly fragmentSecret: string;
  readonly canonicalUrl: string;
}

export interface ParsedInviteFailure {
  readonly ok: false;
  readonly reason: InviteErrorReason;
  readonly roomCode?: string;
}

export type ParsedInvite = ParsedInviteSuccess | ParsedInviteFailure;

export interface ScrubbableWindow {
  readonly location: {
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
  };
  readonly history: {
    replaceState(data: unknown, unused: string, url?: string | URL | null): void;
  };
}

const ROOM_CODE_PATTERN = /^[A-Za-z0-9]{4,16}$/;
const FRAGMENT_SECRET_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

const FORBIDDEN_QUERY_SECRET_KEYS = new Set([
  'secret',
  'token',
  'invite',
  'key',
  'auth',
  'pass',
  'password',
  'credential',
  's',
  't',
  'ticket',
  'pairingsecret',
  'knocktoken',
  'sessiontoken',
]);

/**
 * Checks whether a room display code conforms to the safe alphanumeric format.
 */
export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_PATTERN.test(code);
}

/**
 * Checks whether a fragment secret conforms to the URL-safe token format.
 */
export function isValidFragmentSecret(secret: string): boolean {
  return FRAGMENT_SECRET_PATTERN.test(secret);
}

/**
 * Detects whether a URL attempts to pass an invite secret in query parameters.
 */
export function hasQuerySecret(url: URL): boolean {
  for (const [key] of url.searchParams.entries()) {
    if (FORBIDDEN_QUERY_SECRET_KEYS.has(key.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Parses and validates a room invite URL of the form `/room/:code#<secret>`.
 *
 * Enforces that invite secrets live strictly in the URL `#fragment`, never in
 * query parameters or additional path segments.
 */
export function parseInviteUrl(
  rawUrl: string,
  baseOrigin = 'https://example.invalid'
): ParsedInvite {
  let url: URL;
  try {
    url = new URL(rawUrl, baseOrigin);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0 || segments[0] !== 'room') {
    return { ok: false, reason: 'not_invite_path' };
  }

  const rawCode = segments[1] ?? '';
  if (!isValidRoomCode(rawCode)) {
    return { ok: false, reason: 'invalid_room_code' };
  }

  const roomCode = rawCode.toUpperCase();

  // Reject extra path segments that might carry a secret in the path.
  if (segments.length > 2) {
    return { ok: false, reason: 'secret_in_path', roomCode };
  }

  const rawFragment = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;

  // Reject secrets placed in query params (explicit secret keys, or any query
  // string when no fragment is present).
  if (hasQuerySecret(url) || (url.search.length > 0 && rawFragment.length === 0)) {
    return { ok: false, reason: 'secret_in_query', roomCode };
  }

  if (rawFragment.length === 0) {
    return { ok: false, reason: 'missing_fragment', roomCode };
  }

  if (!isValidFragmentSecret(rawFragment)) {
    return { ok: false, reason: 'invalid_fragment', roomCode };
  }

  return {
    ok: true,
    roomCode,
    fragmentSecret: rawFragment,
    canonicalUrl: `${url.origin}/room/${roomCode}#${rawFragment}`,
  };
}

/**
 * Generates a synthetic preview invite URL for Phase 0 testing and demos.
 * Does not create a live room or mint real credentials.
 */
export function createSyntheticInviteUrl(
  origin: string,
  roomCode = 'STUDY42',
  secret = 'synthetic-preview-token-0001'
): string {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!isValidRoomCode(normalizedCode)) {
    throw new Error('Room code must be 4-16 alphanumeric characters.');
  }
  if (!isValidFragmentSecret(secret)) {
    throw new Error('Invite secret must be 8-128 URL-safe characters.');
  }

  const parsedOrigin = new URL(origin).origin;
  return `${parsedOrigin}/room/${normalizedCode}#${secret}`;
}

/**
 * Removes the `#fragment` from browser history without reloading the page.
 *
 * Reserved for Phase 1 token exchange so that once an invite secret is redeemed
 * for a scoped session, the secret is scrubbed from the address bar and history.
 * Do NOT call on initial load in Phase 0, so deep-link reloads remain functional.
 */
export function scrubInviteFragment(target?: ScrubbableWindow): boolean {
  const win: ScrubbableWindow | undefined =
    target ?? (typeof globalThis.window !== 'undefined' ? globalThis.window : undefined);

  if (!win || !win.location.hash) {
    return false;
  }

  const scrubbedPath = `${win.location.pathname}${win.location.search}`;
  win.history.replaceState(null, '', scrubbedPath);
  return true;
}
