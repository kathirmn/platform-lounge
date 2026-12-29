import { describe, expect, it } from 'vitest';
import {
  BoundedReqIdSet,
  createPairingUrl,
  parseCompanionCommand,
  parsePairingUrl,
} from './companion.js';

describe('packages/protocol companion', () => {
  const validSecret = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345';

  it('creates and parses valid /pair/:code#<secret> URLs and rejects query/path secrets', () => {
    const url = createPairingUrl('https://lounge.example', 'ab12cd', validSecret);
    expect(url).toBe(`https://lounge.example/pair/AB12CD#${validSecret}`);

    expect(parsePairingUrl(url)).toEqual({
      ok: true,
      roomCode: 'AB12CD',
      pairingSecret: validSecret,
      canonicalUrl: url,
    });

    expect(parsePairingUrl(`https://lounge.example/pair/AB12CD?secret=${validSecret}`)).toEqual({
      ok: false,
      reason: 'secret_in_query',
      roomCode: 'AB12CD',
    });

    expect(parsePairingUrl(`https://lounge.example/pair/AB12CD/${validSecret}`)).toEqual({
      ok: false,
      reason: 'secret_in_path',
      roomCode: 'AB12CD',
    });

    expect(parsePairingUrl('https://lounge.example/pair/AB12CD#short')).toEqual({
      ok: false,
      reason: 'invalid_fragment',
      roomCode: 'AB12CD',
    });
  });

  it('validates permitted 3B commands and rejects unknown fields/actions', () => {
    expect(
      parseCompanionCommand(
        JSON.stringify({ v: 1, type: 'command', reqId: 'req_001', pairGen: 1, action: 'setTorch', enabled: true })
      ).ok
    ).toBe(true);

    expect(
      parseCompanionCommand(
        JSON.stringify({ v: 1, type: 'command', reqId: 'req_002', pairGen: 1, action: 'setZoom', value: 2.5 })
      ).ok
    ).toBe(true);

    expect(
      parseCompanionCommand(
        JSON.stringify({ v: 1, type: 'command', reqId: 'req_003', pairGen: 1, action: 'setRotation', degrees: 90 })
      ).ok
    ).toBe(true);

    expect(
      parseCompanionCommand(
        JSON.stringify({ v: 1, type: 'command', reqId: 'req_004', pairGen: 1, action: 'shutter' })
      ).ok
    ).toBe(true);

    // Reject unknown action
    const unknownAction = parseCompanionCommand(
      JSON.stringify({ v: 1, type: 'command', reqId: 'req_005', pairGen: 1, action: 'recordAudio' })
    );
    expect(unknownAction).toEqual({ ok: false, reason: 'unknown_action', reqId: 'req_005' });

    // Reject unknown field
    const extraField = parseCompanionCommand(
      JSON.stringify({ v: 1, type: 'command', reqId: 'req_006', pairGen: 1, action: 'shutter', extra: 1 })
    );
    expect(extraField).toEqual({ ok: false, reason: 'unknown_field', reqId: 'req_006' });

    // Reject invalid rotation
    const badRot = parseCompanionCommand(
      JSON.stringify({ v: 1, type: 'command', reqId: 'req_007', pairGen: 1, action: 'setRotation', degrees: 45 })
    );
    expect(badRot).toEqual({ ok: false, reason: 'invalid_rotation', reqId: 'req_007' });
  });

  it('tracks seen reqIds with bounded FIFO eviction', () => {
    const seen = new BoundedReqIdSet(3);
    seen.add('r1');
    seen.add('r2');
    seen.add('r3');
    expect(seen.has('r1')).toBe(true);
    seen.add('r4');
    expect(seen.size).toBe(3);
    expect(seen.has('r1')).toBe(false);
    expect(seen.has('r4')).toBe(true);
  });
});
