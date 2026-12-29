import { describe, expect, it, vi } from 'vitest';
import {
  createSyntheticInviteUrl,
  parseInviteUrl,
  scrubInviteFragment,
} from './invite.js';

describe('parseInviteUrl', () => {
  it('parses a valid /room/:code#<secret> invite URL', () => {
    const result = parseInviteUrl('https://lounge.example/room/test42#synthetic-secret-token');
    expect(result).toEqual({
      ok: true,
      roomCode: 'TEST42',
      fragmentSecret: 'synthetic-secret-token',
      canonicalUrl: 'https://lounge.example/room/TEST42#synthetic-secret-token',
    });
  });

  it('rejects invite secrets passed in query parameters', () => {
    const withQuerySecret = parseInviteUrl(
      'https://lounge.example/room/TEST42?secret=synthetic-secret-token'
    );
    expect(withQuerySecret).toEqual({
      ok: false,
      reason: 'secret_in_query',
      roomCode: 'TEST42',
    });

    const withTokenAndFragment = parseInviteUrl(
      'https://lounge.example/room/TEST42?token=leaked#synthetic-secret-token'
    );
    expect(withTokenAndFragment).toEqual({
      ok: false,
      reason: 'secret_in_query',
      roomCode: 'TEST42',
    });
  });

  it('rejects extra path segments that could carry secrets in the path', () => {
    const result = parseInviteUrl(
      'https://lounge.example/room/TEST42/synthetic-secret-token'
    );
    expect(result).toEqual({
      ok: false,
      reason: 'secret_in_path',
      roomCode: 'TEST42',
    });
  });

  it('rejects missing or malformed fragments', () => {
    expect(parseInviteUrl('https://lounge.example/room/TEST42')).toEqual({
      ok: false,
      reason: 'missing_fragment',
      roomCode: 'TEST42',
    });

    expect(parseInviteUrl('https://lounge.example/room/TEST42#short')).toEqual({
      ok: false,
      reason: 'invalid_fragment',
      roomCode: 'TEST42',
    });
  });

  it('rejects non-invite paths and invalid room codes', () => {
    expect(parseInviteUrl('https://lounge.example/')).toEqual({
      ok: false,
      reason: 'not_invite_path',
    });

    expect(parseInviteUrl('https://lounge.example/room/bad-code!#synthetic-secret-token')).toEqual({
      ok: false,
      reason: 'invalid_room_code',
    });
  });
});

describe('createSyntheticInviteUrl', () => {
  it('generates a valid synthetic invite URL with fragment secret', () => {
    const url = createSyntheticInviteUrl('https://lounge.example', 'test42', 'synthetic-secret-token');
    expect(url).toBe('https://lounge.example/room/TEST42#synthetic-secret-token');
    expect(parseInviteUrl(url).ok).toBe(true);
  });
});

describe('scrubInviteFragment', () => {
  it('removes the URL fragment via history.replaceState without reloading', () => {
    const replaceState = vi.fn();
    const mockWindow = {
      location: {
        pathname: '/room/TEST42',
        search: '',
        hash: '#synthetic-secret-token',
      },
      history: {
        replaceState,
      },
    };

    const scrubbed = scrubInviteFragment(mockWindow);
    expect(scrubbed).toBe(true);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/room/TEST42');
  });

  it('returns false and does not call replaceState when no fragment is present', () => {
    const replaceState = vi.fn();
    const mockWindow = {
      location: {
        pathname: '/room/TEST42',
        search: '',
        hash: '',
      },
      history: {
        replaceState,
      },
    };

    expect(scrubInviteFragment(mockWindow)).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });
});
