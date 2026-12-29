import type { TurnIceServer } from '@platform-lounge/protocol';

export const TURN_TTL_SECONDS = 7200;
const PROVIDER_TIMEOUT_MS = 5000;

/** Worker vars and secrets that control relay issuance. All are optional and fail safe. */
export interface TurnEnv {
  readonly TURN_ENABLED?: string;
  readonly TURN_PROVIDER_MODE?: string;
  readonly TURN_METER_MODE?: string;
  readonly TURN_MAX_GRANTS_PER_PERIOD?: string;
  readonly TURN_MOCK_TTL_SECONDS?: string;
  readonly CF_TURN_TOKEN_ID?: string;
  readonly CF_TURN_API_TOKEN?: string;
}

export interface TurnCredentials {
  readonly iceServers: readonly TurnIceServer[];
  readonly ttlSeconds: number;
  readonly expiresAt: number;
}

export interface TurnProvider {
  mint(): Promise<TurnCredentials>;
}

export class TurnProviderError extends Error {
  /** True only when the provider definitely issued nothing, so its grant can be returned. */
  public readonly notIssued: boolean;

  constructor(notIssued: boolean) {
    // Never include provider responses here: they can contain credentials.
    super('turn_provider_error');
    this.notIssued = notIssued;
  }
}

function relayServers(value: unknown): TurnIceServer[] {
  const list = (value as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: Partial<RTCIceServerLike> | null) => {
    const urls = (Array.isArray(entry?.urls) ? entry.urls : [entry?.urls]).filter(
      (url): url is string => typeof url === 'string' && /^turns?:/.test(url)
    );
    return urls.length > 0 && typeof entry?.username === 'string' && typeof entry.credential === 'string'
      ? [{ urls, username: entry.username, credential: entry.credential }]
      : [];
  });
}

interface RTCIceServerLike {
  urls: unknown;
  username: unknown;
  credential: unknown;
}

export class CloudflareTurnProvider implements TurnProvider {
  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init)
  ) {}

  public async mint(): Promise<TurnCredentials> {
    const requestedAt = Date.now();
    let response: Response;
    try {
      response = await this.fetcher(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(this.keyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.keySecret}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        }
      );
    } catch {
      throw new TurnProviderError(false);
    }
    if (!response.ok) {
      throw new TurnProviderError(response.status >= 400 && response.status < 500);
    }
    const iceServers = relayServers(await response.json().catch(() => null));
    if (iceServers.length === 0) throw new TurnProviderError(false);
    return {
      iceServers,
      ttlSeconds: TURN_TTL_SECONDS,
      expiresAt: requestedAt + TURN_TTL_SECONDS * 1000,
    };
  }
}

/** Automated tests only. The address is loopback, so it can never relay or be metered. */
export class MockTurnProvider implements TurnProvider {
  constructor(private readonly ttlSeconds = TURN_TTL_SECONDS) {}

  public async mint(): Promise<TurnCredentials> {
    const id = crypto.randomUUID();
    return {
      iceServers: [
        { urls: ['turn:127.0.0.1:9?transport=udp'], username: `mock-user-${id}`, credential: `mock-credential-${id}` },
      ],
      ttlSeconds: this.ttlSeconds,
      expiresAt: Date.now() + this.ttlSeconds * 1000,
    };
  }
}

export function createTurnProvider(env: TurnEnv): TurnProvider | null {
  if (env.TURN_PROVIDER_MODE === 'mock') {
    const ttl = Number(env.TURN_MOCK_TTL_SECONDS);
    return new MockTurnProvider(Number.isInteger(ttl) && ttl > 0 ? ttl : undefined);
  }
  if (env.CF_TURN_TOKEN_ID && env.CF_TURN_API_TOKEN) {
    return new CloudflareTurnProvider(env.CF_TURN_TOKEN_ID, env.CF_TURN_API_TOKEN);
  }
  return null;
}

/** Global off switch. Anything except an explicit "true" plus a usable provider is off. */
export function isTurnConfigured(env: TurnEnv): boolean {
  return env.TURN_ENABLED === 'true' && createTurnProvider(env) !== null;
}
