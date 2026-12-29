import { describe, expect, it, vi } from 'vitest';
import { CompanionPeerConnection } from './companionConnection.js';

class MockCompanionPC {
  public signalingState: RTCSignalingState = 'stable';
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';
  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;

  public iceGatheringState: RTCIceGatheringState = 'new';
  public onicegatheringstatechange: (() => void) | null = null;
  public createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'local-offer' }));
  public createAnswer = vi.fn(async () => ({ type: 'answer', sdp: 'local-answer' }));
  public addIceCandidate = vi.fn<(candidate: RTCIceCandidateInit) => Promise<void>>().mockResolvedValue(undefined);

  public async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
  }

  public async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.localDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
  }

  public onicecandidate: ((e: { candidate: RTCIceCandidate | null }) => void) | null = null;
  public ontrack: ((e: { track: MediaStreamTrack; streams: MediaStream[] }) => void) | null = null;
  public ondatachannel: ((e: { channel: RTCDataChannel }) => void) | null = null;
  public onconnectionstatechange: (() => void) | null = null;
  public oniceconnectionstatechange: (() => void) | null = null;

  public readonly transceivers: string[] = [];
  public readonly channels: Array<{ label: string; close: ReturnType<typeof vi.fn> }> = [];
  public readonly closeSpy = vi.fn();

  public addTransceiver(kind: string) {
    this.transceivers.push(kind);
    return { sender: {} };
  }

  public createDataChannel(label: string) {
    const ch = { label, binaryType: 'arraybuffer', close: vi.fn() };
    this.channels.push(ch);
    return ch as unknown as RTCDataChannel;
  }

  public readonly replaceTrackSpy = vi.fn().mockResolvedValue(undefined);

  public addTrack() {
    return { replaceTrack: this.replaceTrackSpy };
  }

  public close() {
    this.closeSpy();
  }
}

describe('CompanionPeerConnection (Phase 3C/4B companion-transfer & video suspend)', () => {
  it('creates video-only transceiver plus both companion-control and companion-transfer DataChannels and closes both on revoke', () => {
    const mockPc = new MockCompanionPC();
    const controlSpy = vi.fn();
    const transferSpy = vi.fn();

    const ownerLink = new CompanionPeerConnection({
      side: 'owner',
      remotePeerId: 'peer_phone01',
      peerConnectionFactory: () => mockPc as unknown as RTCPeerConnection,
      callbacks: {
        onSignalOffer: vi.fn(),
        onSignalAnswer: vi.fn(),
        onSignalIce: vi.fn(),
        onStateChange: vi.fn(),
        onControlChannel: controlSpy,
        onTransferChannel: transferSpy,
      },
    });

    expect(mockPc.transceivers).toEqual(['video']);
    expect(mockPc.channels.map((c) => c.label)).toEqual([
      'companion-control',
      'companion-transfer',
    ]);
    expect(controlSpy).toHaveBeenCalledTimes(1);
    expect(transferSpy).toHaveBeenCalledTimes(1);

    ownerLink.close();
    expect(mockPc.channels[0]?.close).toHaveBeenCalledTimes(1);
    expect(mockPc.channels[1]?.close).toHaveBeenCalledTimes(1);
    expect(mockPc.closeSpy).toHaveBeenCalledTimes(1);
  });

  it('forbids attaching audio tracks and suspends/resumes video forwarding cleanly for Sketch Mode', async () => {
    const mockPc = new MockCompanionPC();
    const phoneLink = new CompanionPeerConnection({
      side: 'companion',
      remotePeerId: 'peer_owner01',
      peerConnectionFactory: () => mockPc as unknown as RTCPeerConnection,
      callbacks: {
        onSignalOffer: vi.fn(),
        onSignalAnswer: vi.fn(),
        onSignalIce: vi.fn(),
        onStateChange: vi.fn(),
        onControlChannel: vi.fn(),
      },
    });

    const audioTrack = { kind: 'audio' } as MediaStreamTrack;
    expect(() => phoneLink.attachLocalVideoTrack(audioTrack, {} as MediaStream)).toThrow(
      /forbids audio/i
    );

    const videoTrack = { kind: 'video' } as MediaStreamTrack;
    phoneLink.attachLocalVideoTrack(videoTrack, {} as MediaStream);

    await phoneLink.suspendVideoForwarding();
    expect(mockPc.replaceTrackSpy).toHaveBeenCalledWith(null);

    await phoneLink.resumeVideoForwarding(videoTrack);
    expect(mockPc.replaceTrackSpy).toHaveBeenCalledWith(videoTrack);

    phoneLink.close();
  });
});

describe('companion negotiation', () => {
  function setup(side: 'owner' | 'companion') {
    const pc = new MockCompanionPC();
    const callbacks = {
      onSignalOffer: vi.fn(),
      onSignalAnswer: vi.fn(),
      onSignalIce: vi.fn(),
      onStateChange: vi.fn(),
      onControlChannel: vi.fn(),
      onDiagnostics: vi.fn(),
    };
    const link = new CompanionPeerConnection({
      side, callbacks, remotePeerId: 'peer_other01',
      peerConnectionFactory: (config) => {
        expect(config.iceServers?.length).toBeGreaterThan(1);
        return pc as unknown as RTCPeerConnection;
      },
    });
    return { pc, callbacks, link };
  }

  it.each(['owner', 'companion'] as const)('orders early and concurrent ICE for %s', async (side) => {
    const { pc, link } = setup(side);
    if (side === 'owner') await link.startOffer();
    await link.handleRemoteIce({ candidate: 'stale' });
    await link.handleRemoteIce({ candidate: 'early' });
    expect(pc.addIceCandidate).not.toHaveBeenCalled();
    pc.addIceCandidate.mockRejectedValueOnce(new Error('stale'));
    await Promise.all([
      side === 'owner' ? link.handleRemoteAnswer('answer') : link.handleRemoteOffer('offer'),
      link.handleRemoteIce({ candidate: 'during' }),
    ]);
    expect(pc.addIceCandidate.mock.calls.map(([c]) => c.candidate)).toEqual([
      'stale', 'early', 'during',
    ]);
    link.close();
  });

  it('reports gathering, prioritizes ICE failures and coalesces overlapping retries', async () => {
    const { pc, callbacks, link } = setup('owner');
    await link.startOffer();
    await link.handleRemoteAnswer('answer');
    pc.connectionState = 'connected';
    pc.iceConnectionState = 'connected';
    pc.iceGatheringState = 'complete';
    pc.onicegatheringstatechange?.();
    expect(callbacks.onDiagnostics).toHaveBeenCalledWith({
      connectionState: 'connected', iceConnectionState: 'connected', iceGatheringState: 'complete',
    });
    pc.onconnectionstatechange?.();
    expect(link.getState()).toBe('connected');
    pc.iceConnectionState = 'disconnected';
    pc.oniceconnectionstatechange?.();
    expect(link.getState()).toBe('disconnected');
    pc.iceConnectionState = 'failed';
    pc.oniceconnectionstatechange?.();
    expect(link.getState()).toBe('failed');
    await Promise.all([link.startOffer(true), link.startOffer(true)]);
    expect(pc.createOffer).toHaveBeenCalledTimes(2);
    expect(pc.createOffer).toHaveBeenLastCalledWith({ iceRestart: true });
    await link.handleRemoteIce({ candidate: 'restart' });
    expect(pc.addIceCandidate).not.toHaveBeenCalled();
    await link.handleRemoteAnswer('fresh');
    expect(pc.addIceCandidate).toHaveBeenCalledTimes(1);
    link.close();
  });
});
