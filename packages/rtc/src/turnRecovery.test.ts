import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanionPeerConnection } from './companionConnection.js';
import { StudyPeerConnection } from './peerConnection.js';
import { DIRECT_GRACE_MS, type RelayNotice } from './turnRecovery.js';

class FakePC extends EventTarget {
  signalingState: RTCSignalingState = 'stable';
  connectionState: RTCPeerConnectionState = 'new';
  iceConnectionState: RTCIceConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  onconnectionstatechange: (() => void) | null = null;
  relay = false;
  setConfiguration = vi.fn((config: RTCConfiguration) => { this.config = config; });
  restartIce = vi.fn();
  createOffer = vi.fn(async () => ({ type: 'offer' as const, sdp: 'offer' }));
  constructor(public config: RTCConfiguration) { super(); }
  getConfiguration() { return this.config; }
  getSenders() { return []; }
  getTransceivers() { return []; }
  addTransceiver() { return { sender: {} }; }
  createDataChannel(label: string) { return { label, close() {} }; }
  async createAnswer() { return { type: 'answer' as const, sdp: 'answer' }; }
  async setLocalDescription(d: RTCSessionDescriptionInit) {
    this.localDescription = d;
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) { this.remoteDescription = d; this.signalingState = 'stable'; }
  async getStats() {
    return new Map<string, object>([
      ['t', { type: 'transport', selectedCandidatePairId: 'p' }],
      ['p', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'l', remoteCandidateId: 'r' }],
      ['l', { type: 'local-candidate', candidateType: 'host', address: '10.0.0.1' }],
      ['r', { type: 'remote-candidate', candidateType: this.relay ? 'relay' : 'srflx', address: '203.0.113.5' }],
    ]);
  }
  close() {}
  go(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.iceConnectionState = state === 'connecting' ? 'checking' : (state as RTCIceConnectionState);
    this.onconnectionstatechange?.();
    this.dispatchEvent(new Event('connectionstatechange'));
  }
}

const credentials = {
  iceServers: [{ urls: ['turn:relay.test'], username: 'u', credential: 'c' }],
  ttlSeconds: 7200, expiresAt: Date.now() + 7200_000, isRenewal: false,
};
const urls = (pc: FakePC) => (pc.config.iceServers ?? []).flatMap((s) => s.urls);

function base() {
  const notices: (RelayNotice | null)[] = [];
  const requests: string[] = [];
  const offers: string[] = [];
  const samples: string[] = [];
  return {
    notices, requests, offers, samples,
    common: {
      onSignalOffer: (_: string, sdp: string) => void offers.push(sdp),
      onSignalAnswer: vi.fn(), onSignalIce: vi.fn(), onStateChange: vi.fn(),
      onTurnRequest: (_: string, reason: string) => void requests.push(reason),
      onSample: ({ route }: { route: string }) => void samples.push(route),
    },
  };
}

function student(localPeerId: string, remotePeerId: string) {
  const t = base();
  let pc!: FakePC;
  const link = new StudyPeerConnection({
    localPeerId, remotePeerId,
    peerConnectionFactory: (c) => (pc = new FakePC(c)) as unknown as RTCPeerConnection,
    callbacks: {
      ...t.common, onRemoteAudioStream: vi.fn(), onDataChannel: vi.fn(),
      onRelayNotice: (_, n) => void t.notices.push(n),
    },
  });
  return { ...t, link, pc };
}

function phoneLink(side: 'owner' | 'companion') {
  const t = base();
  let pc!: FakePC;
  const link = new CompanionPeerConnection({
    side, remotePeerId: 'peer_other',
    peerConnectionFactory: (c) => (pc = new FakePC(c)) as unknown as RTCPeerConnection,
    callbacks: { ...t.common, onControlChannel: vi.fn(), onRelayNotice: (n) => void t.notices.push(n) },
  });
  return { ...t, link, pc };
}

const makers = {
  'student offerer': () => student('peer_b', 'peer_a'),
  'student answerer': () => student('peer_a', 'peer_b'),
  'laptop to phone': () => phoneLink('owner'),
  'phone to laptop': () => phoneLink('companion'),
};

describe('relay recovery', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  for (const [name, make] of Object.entries(makers)) {
    const offerer = name === 'student offerer' || name === 'laptop to phone';

    it(`${name}: starts STUN-only and asks once after the direct grace window`, async () => {
      const { pc, requests, link } = make();
      expect(urls(pc).every((u) => String(u).startsWith('stun:'))).toBe(true);
      await vi.advanceTimersByTimeAsync(DIRECT_GRACE_MS - 1);
      expect(requests).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      pc.go('failed');
      expect(requests).toEqual(['direct_timeout']);
      link.close();
    });

    it(`${name}: asks at once on ICE failure and touches only its own connection`, async () => {
      const failing = make();
      const healthy = make();
      healthy.pc.go('connected');
      failing.pc.go('failed');
      expect(failing.requests).toEqual(['ice_failed']);
      failing.link.applyTurnCredentials(credentials);
      await vi.advanceTimersByTimeAsync(DIRECT_GRACE_MS * 2);

      expect(failing.pc.setConfiguration).toHaveBeenCalledTimes(1);
      expect(urls(failing.pc)).toContain('turn:relay.test');
      expect(urls(failing.pc)).toContain('stun:stun.cloudflare.com:3478');
      expect(failing.pc.restartIce).toHaveBeenCalledTimes(offerer ? 1 : 0);
      expect(failing.offers).toHaveLength(offerer ? 1 : 0);

      expect(healthy.requests).toEqual([]);
      expect(healthy.pc.setConfiguration).not.toHaveBeenCalled();
      expect(healthy.pc.restartIce).not.toHaveBeenCalled();
      failing.link.close();
      healthy.link.close();
    });
  }

  it('stays quiet when direct connects in time, and ignores credentials that arrive too late', async () => {
    const quick = student('peer_b', 'peer_a');
    quick.pc.go('connected');
    await vi.advanceTimersByTimeAsync(DIRECT_GRACE_MS * 3);
    expect(quick.requests).toEqual([]);

    const late = student('peer_b', 'peer_a');
    await vi.advanceTimersByTimeAsync(DIRECT_GRACE_MS);
    late.pc.go('connected');
    late.link.applyTurnCredentials(credentials);
    expect(late.pc.setConfiguration).not.toHaveBeenCalled();
    expect(late.notices.at(-1)).toBeNull();
    quick.link.close();
    late.link.close();
  });

  it('keeps the mute choice through a relay restart', () => {
    const { link, pc } = student('peer_b', 'peer_a');
    const track = { kind: 'audio', enabled: true } as MediaStreamTrack;
    void link.setLocalAudioTrack(track);
    pc.go('failed');
    link.applyTurnCredentials(credentials);
    pc.go('connected');
    expect(link.isMuted()).toBe(true);
    expect(track.enabled).toBe(false);
    link.close();
  });

  it('renews at 80% of the TTL only while relayed, without leaving the connected state', async () => {
    for (const relay of [true, false]) {
      const { link, pc, requests, samples } = student('peer_b', 'peer_a');
      pc.go('failed');
      link.applyTurnCredentials(credentials);
      pc.relay = relay;
      pc.go('connected');
      await vi.advanceTimersByTimeAsync(0.8 * 7200_000 - 1000);
      expect(samples.at(-1)).toBe(relay ? 'relayed' : 'direct-internet');
      expect(requests).toEqual(['ice_failed']);
      await vi.advanceTimersByTimeAsync(2000);
      expect(requests).toEqual(relay ? ['ice_failed', 'relay_renewal'] : ['ice_failed']);
      link.applyTurnCredentials({ ...credentials, isRenewal: true });
      expect(link.getState()).toBe('connected');
      link.close();
    }
  });

  it('reports a denied renewal on a live link, and a denied fallback only on the broken one', async () => {
    const relayed = student('peer_b', 'peer_a');
    relayed.pc.go('failed');
    relayed.link.applyTurnCredentials(credentials);
    relayed.pc.relay = true;
    relayed.pc.go('connected');
    await vi.advanceTimersByTimeAsync(0.8 * 7200_000 + 10);
    relayed.link.denyTurn('used up');
    expect(relayed.notices.at(-1)).toEqual({ phase: 'denied', renewal: true, message: 'used up' });
    expect(relayed.link.getState()).toBe('connected');

    const fine = student('peer_b', 'peer_a');
    fine.pc.go('connected');
    fine.link.denyTurn('used up');
    expect(fine.notices).toEqual([]);

    const broken = student('peer_b', 'peer_a');
    broken.pc.go('failed');
    broken.link.denyTurn('used up');
    expect(broken.notices.at(-1)).toMatchObject({ phase: 'denied', renewal: false });
    broken.link.retryDirect();
    expect(broken.notices.at(-1)).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(broken.offers).toHaveLength(1);
    expect(urls(broken.pc).some((u) => String(u).startsWith('turn'))).toBe(false);
    for (const l of [relayed, fine, broken]) l.link.close();
  });

  it('surfaces silence from the room and a relay that cannot connect', async () => {
    const silent = student('peer_b', 'peer_a');
    silent.pc.go('failed');
    await vi.advanceTimersByTimeAsync(12_000);
    expect(silent.notices.at(-1)).toMatchObject({ phase: 'denied' });

    const dead = student('peer_b', 'peer_a');
    dead.pc.go('failed');
    dead.link.applyTurnCredentials(credentials);
    dead.pc.go('connecting');
    dead.pc.go('failed');
    expect(dead.notices.at(-1)).toMatchObject({ phase: 'denied' });
    expect(dead.requests).toEqual(['ice_failed']);
    silent.link.close();
    dead.link.close();
  });
});
