import { describe, expect, it, vi } from 'vitest';
import { CloudflareTurnProvider, MockTurnProvider, createTurnProvider, isTurnConfigured } from './provider.js';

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
