import { describe, expect, it, vi } from 'vitest';
import { CompanionPeerConnection } from './companionConnection.js';

class MockCompanionPC {
  public signalingState: RTCSignalingState = 'stable';
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';
  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;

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
