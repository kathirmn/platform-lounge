import { describe, expect, it, vi } from 'vitest';
import { turnProviderName, CloudflareTurnProvider, MockTurnProvider, createTurnProvider, isTurnConfigured } from './provider.js';

const cloudflareBody = {
  iceServers: [
    { urls: ['stun:stun.cloudflare.com:3478'] },
    {
      urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
      username: 'user',
      credential: 'pass',
    },
  ],
};

describe('TURN providers', () => {
  it('requests two-hour credentials and returns only relay servers', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(cloudflareBody), { status: 201 }));
    const result = await new CloudflareTurnProvider('key-id', 'key-secret', fetcher).mint();
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://rtc.live.cloudflare.com/v1/turn/keys/key-id/credentials/generate-ice-servers');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"ttl":7200}');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer key-secret');
    expect(result.ttlSeconds).toBe(7200);
    expect(result.iceServers).toEqual([cloudflareBody.iceServers[1]]);
    expect(JSON.stringify(result)).not.toContain('key-secret');
  });

  it('separates definite refusals from unknown outcomes and never leaks the response', async () => {
    const attempt = (fetcher: typeof fetch) => new CloudflareTurnProvider('id', 's3cret', fetcher).mint();
    await expect(attempt(async () => new Response('s3cret', { status: 401 }))).rejects.toMatchObject({ notIssued: true });
    await expect(attempt(async () => new Response('', { status: 503 }))).rejects.toMatchObject({ notIssued: false });
    await expect(attempt(async () => { throw new Error('s3cret'); })).rejects.toMatchObject({
      notIssued: false,
      message: 'turn_provider_error',
    });
    await expect(attempt(async () => new Response('{}', { status: 201 }))).rejects.toMatchObject({ notIssued: false });
  });

  it('needs both secrets, and uses the mock only when asked', () => {
    expect(createTurnProvider({})).toBeNull();
    expect(createTurnProvider({ CF_TURN_TOKEN_ID: 'a' })).toBeNull();
    const secrets = { CF_TURN_TOKEN_ID: 'a', CF_TURN_API_TOKEN: 'b' };
    expect(createTurnProvider(secrets)).toBeInstanceOf(CloudflareTurnProvider);
    expect(isTurnConfigured(secrets)).toBe(false);
    expect(isTurnConfigured({ ...secrets, TURN_ENABLED: 'true' })).toBe(true);
    expect(createTurnProvider({ TURN_PROVIDER_MODE: 'mock' })).toBeInstanceOf(MockTurnProvider);
  });
});

describe('pilot providers', () => {
  it.each(['turnix', 'metered'])('maps %s responses without forwarding secrets', async (mode) => {
    const env = { TURN_ENABLED: 'true', TURN_PROVIDER_MODE: mode, TURNIX_API_TOKEN: 'key-private',
      TURNIX_PREFERRED_REGION: 'eu', METERED_APP_NAME: 'pilot', METERED_API_KEY: 'key-private' };
    expect(turnProviderName({})).toBe('cloudflare');
    expect(turnProviderName(env)).toBe(mode);
    expect(isTurnConfigured(env)).toBe(true);
    expect(isTurnConfigured({ ...env, TURN_ENABLED: 'false' })).toBe(false);
    expect(isTurnConfigured({ TURN_ENABLED: 'true', TURN_PROVIDER_MODE: mode })).toBe(false);
    const payload = mode === 'turnix'
      ? { ...cloudflareBody, expiresAt: new Date(Date.now() + 3600000).toISOString() }
      : cloudflareBody.iceServers;
    const mock = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(payload))
      .mockRejectedValueOnce(new Error('apiKey=key-private'));
    vi.stubGlobal('fetch', mock);
    try {
      const provider = createTurnProvider(env)!;
      const result = await provider.mint();
      expect(result.iceServers).toEqual([cloudflareBody.iceServers[1]]);
      expect(result.ttlSeconds).toBe(3600);
      expect(JSON.stringify(result)).not.toContain('key-private');
      const [url, init] = mock.mock.calls[0]!;
      if (mode === 'turnix') {
        expect(url).toBe('https://turnix.io/api/v1/credentials/ice');
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ ttl: 3600, preferred_region: 'eu' });
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer key-private');
      } else {
        expect(url).toBe('https://pilot.metered.live/api/v1/turn/credentials?apiKey=key-private');
        expect(init?.method).toBe('GET');
      }
      await expect(provider.mint()).rejects.toMatchObject({ message: 'turn_provider_error', notIssued: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
