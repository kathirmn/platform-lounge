import { expect, it, vi } from 'vitest';
import { pilotReport, releaseMedia } from './pilot';

it('allows only coarse diagnostics even when input contains private fields', () => {
  const secret = 'ROOM99 Alice #invite pairingSecret sessionToken 192.0.2.4 fe80::2 turn:private v=0 a=candidate:';
  const input = {
    roomMode: 'hangout', faceVideoActive: true, screenShareActive: false, chat: secret, reaction: '🔥',
    health: { phase: '7A', buildId: secret, turnProvider: secret },
    userAgent: 'Chrome Android ' + secret, roomCode: secret, nickname: secret, guesses: secret,
    relayPolicy: 'direct-only', roomPeerCount: 2, companionPaired: true, deckPageCount: 3,
    liveDeskActive: false, peers: [{ connectionState: 'connected', iceConnectionState: secret,
      routeClass: secret, dataChannelState: 'open', credential: secret, sdp: secret }],
  };
  const text = pilotReport(input);
  expect(JSON.parse(text)).toMatchObject({ roomMode: 'hangout', faceVideoActive: true, screenShareActive: false });
  expect(text).not.toContain('🔥');
  for (const word of secret.split(' ')) expect(text).not.toContain(word);
  expect(JSON.parse(text).peers).toEqual([{ connectionState: 'connected', iceConnectionState: 'unknown',
    routeClass: 'unknown', dataChannelState: 'open' }]);
});

it('releases every page and microphone on leave', () => {
  const revoke = vi.fn();
  const stop = vi.fn();
  const images = new Map([['a', { objectUrl: 'blob:a' }], ['b', { objectUrl: 'blob:b' }]]);
  vi.stubGlobal('URL', { revokeObjectURL: revoke });
  try {
    releaseMedia({ stop } as unknown as MediaStreamTrack, images);
    expect(stop).toHaveBeenCalledOnce();
    expect(revoke.mock.calls.flat()).toEqual(['blob:a', 'blob:b']);
    expect(images.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
