import { describe, expect, it } from 'vitest';
import {
  MAX_SIGNALING_FRAME_BYTES,
  PROTOCOL_VERSION,
  parseClientSignalingMessage,
  sanitizeNickname,
} from './signaling.js';

describe('parseClientSignalingMessage', () => {
  it('accepts valid versioned signaling messages', () => {
    const auth = parseClientSignalingMessage(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: 'auth',
        roomCode: 'ab12cd',
        ticket: 'valid_ticket_1234567890',
      })
    );
    expect(auth).toEqual({
      ok: true,
      message: {
        v: 1,
        type: 'auth',
        roomCode: 'AB12CD',
        ticket: 'valid_ticket_1234567890',
      },
    });

    const offer = parseClientSignalingMessage(
      JSON.stringify({
        v: 1,
        type: 'offer',
        roomCode: 'AB12CD',
        to: 'peer_123456',
        sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n',
      })
    );
    expect(offer.ok).toBe(true);

    const ice = parseClientSignalingMessage(
      JSON.stringify({
        v: 1,
        type: 'ice',
        roomCode: 'AB12CD',
        to: 'peer_123456',
        candidate: {
          candidate: 'candidate:1 1 UDP 2122252543 192.0.2.1 54321 typ host',
          sdpMid: '0',
          sdpMLineIndex: 0,
        },
      })
    );
    expect(ice.ok).toBe(true);

    const wake = parseClientSignalingMessage(
      JSON.stringify({ v: 1, type: 'wake-probe', roomCode: 'AB12CD' })
    );
    expect(wake.ok).toBe(true);
  });

  it('rejects binary WebSocket frames', () => {
    const result = parseClientSignalingMessage(new ArrayBuffer(16));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('binary_not_allowed');
    }
  });

  it('rejects frames larger than 16 KiB', () => {
    const huge = JSON.stringify({
      v: 1,
      type: 'offer',
      roomCode: 'AB12CD',
      to: 'peer_123456',
      sdp: 'a'.repeat(MAX_SIGNALING_FRAME_BYTES + 100),
    });
    const result = parseClientSignalingMessage(huge);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('frame_too_large');
    }
  });

  it('rejects forbidden study content types without echoing payload', () => {
    for (const forbiddenType of ['snapshot', 'chat', 'image', 'pin', 'draw', 'pdf', 'file']) {
      const canary = 'PRIVATE_CANARY_STUDY_BYTES_999';
      const result = parseClientSignalingMessage(
        JSON.stringify({
          v: 1,
          type: forbiddenType,
          roomCode: 'AB12CD',
          payload: canary,
        })
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('forbidden_payload');
        expect(result.message).not.toContain(canary);
      }
    }
  });

  it('rejects spoofed sender identity (from field) and unknown fields', () => {
    const spoofed = parseClientSignalingMessage(
      JSON.stringify({
        v: 1,
        type: 'offer',
        roomCode: 'AB12CD',
        from: 'peer_host_fake',
        to: 'peer_target1',
        sdp: 'v=0',
      })
    );
    expect(spoofed.ok).toBe(false);
    if (!spoofed.ok) {
      expect(spoofed.code).toBe('spoofed_sender');
    }

    const extraField = parseClientSignalingMessage(
      JSON.stringify({
        v: 1,
        type: 'leave',
        roomCode: 'AB12CD',
        extra: 'nope',
      })
    );
    expect(extraField.ok).toBe(false);
    if (!extraField.ok) {
      expect(extraField.code).toBe('unknown_field');
    }

    const extraIceField = parseClientSignalingMessage(
      JSON.stringify({
        v: 1,
        type: 'ice',
        roomCode: 'AB12CD',
        to: 'peer_target1',
        candidate: {
          candidate: 'candidate:1',
          injected: true,
        },
      })
    );
    expect(extraIceField.ok).toBe(false);
    if (!extraIceField.ok) {
      expect(extraIceField.code).toBe('unknown_field');
    }
  });

  it('rejects unsupported protocol versions', () => {
    const result = parseClientSignalingMessage(
      JSON.stringify({ v: 2, type: 'leave', roomCode: 'AB12CD' })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('unsupported_version');
    }
  });
});

describe('sanitizeNickname', () => {
  it('trims, collapses spaces, truncates to 32 chars, and falls back when empty', () => {
    expect(sanitizeNickname('  Alice   Smith  ')).toBe('Alice Smith');
    expect(sanitizeNickname('   ', 'Host')).toBe('Host');
    expect(sanitizeNickname('a'.repeat(50)).length).toBe(32);
  });
});

describe('turn-fallback-request parsing', () => {
  const base = {
    v: 1, type: 'turn-fallback-request', roomCode: 'AB12CD',
    targetPeerId: 'peer_target', reason: 'ice_failed', requestId: 'request-01',
  };
  const parse = (extra: object) => parseClientSignalingMessage(JSON.stringify({ ...base, ...extra }));

  it('accepts the three reasons and nothing else', () => {
    for (const reason of ['ice_failed', 'direct_timeout', 'relay_renewal']) {
      expect(parse({ reason })).toMatchObject({ ok: true, message: { reason, targetPeerId: 'peer_target' } });
    }
    for (const bad of [{ reason: 'faster' }, { requestId: 'x' }, { requestId: 'a b c d e f' }, { targetPeerId: '' }]) {
      expect(parse(bad)).toMatchObject({ ok: false, code: 'invalid_field' });
    }
    expect(parse({ from: 'peer_other' })).toMatchObject({ ok: false, code: 'spoofed_sender' });
    expect(parse({ iceServers: [] })).toMatchObject({ ok: false, code: 'unknown_field' });
  });
});
