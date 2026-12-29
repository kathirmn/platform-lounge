import { describe, expect, it, vi } from 'vitest';
import {
  StudyPeerConnection,
  preferMonoOpusSdp,
  selectNegotiationRole,
} from './peerConnection.js';

class MockRTCPeerConnection {
  public signalingState: RTCSignalingState = 'stable';
  public connectionState: RTCPeerConnectionState = 'new';
  public iceConnectionState: RTCIceConnectionState = 'new';
  public localDescription: RTCSessionDescriptionInit | null = null;
  public remoteDescription: RTCSessionDescriptionInit | null = null;

  public onnegotiationneeded: (() => void) | null = null;
  public onicecandidate: ((e: { candidate: RTCIceCandidate | null }) => void) | null = null;
  public ontrack: ((e: { track: MediaStreamTrack; streams: MediaStream[] }) => void) | null = null;
  public ondatachannel: ((e: { channel: RTCDataChannel }) => void) | null = null;
  public onconnectionstatechange: (() => void) | null = null;
  public oniceconnectionstatechange: (() => void) | null = null;

  public readonly replaceTrackSpy = vi.fn(async () => undefined);
  public readonly setParametersSpy = vi.fn(async () => undefined);
  public readonly rollbackSpy = vi.fn();
  public readonly restartIceSpy = vi.fn();
  public readonly createdChannels: string[] = [];

  public addTransceiver() {
    return {
      sender: {
        replaceTrack: this.replaceTrackSpy,
        getParameters: () => ({ encodings: [{}] }),
        setParameters: this.setParametersSpy,
      },
    };
  }

  public createDataChannel(label: string) {
    this.createdChannels.push(label);
    return {
      label,
      binaryType: 'arraybuffer',
      close: vi.fn(),
    } as unknown as RTCDataChannel;
  }

  public async createOffer() {
    return { type: 'offer' as const, sdp: 'v=0\r\na=rtpmap:111 opus/48000/2\r\n' };
  }

  public async createAnswer() {
    return { type: 'answer' as const, sdp: 'v=0\r\na=rtpmap:111 opus/48000/2\r\n' };
  }

  public async setLocalDescription(desc: RTCSessionDescriptionInit) {
    if (desc.type === 'rollback') {
      this.rollbackSpy();
      this.signalingState = 'stable';
      this.localDescription = null;
      return;
    }
    this.localDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
  }

  public async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    this.remoteDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
  }

  public async addIceCandidate() {
    return undefined;
  }

  public restartIce() {
    this.restartIceSpy();
  }

  public close() {
    this.connectionState = 'closed';
  }
}

describe('packages/rtc', () => {
  it('assigns deterministic polite/impolite roles from sorted peer IDs', () => {
    expect(selectNegotiationRole('peer_aaa', 'peer_bbb')).toBe('polite');
    expect(selectNegotiationRole('peer_bbb', 'peer_aaa')).toBe('impolite');
    expect(() => selectNegotiationRole('peer_same', 'peer_same')).toThrow();
  });

  it('tunes Opus SDP parameters for mono 32 kbps', () => {
    const sdp = 'v=0\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10\r\n';
    const tuned = preferMonoOpusSdp(sdp);
    expect(tuned).toContain('stereo=0');
    expect(tuned).toContain('maxaveragebitrate=32000');
  });

  it('handles simultaneous offer collision via perfect negotiation (polite rolls back, impolite ignores)', async () => {
    const politeMock = new MockRTCPeerConnection();
    const impoliteMock = new MockRTCPeerConnection();
    const politeAnswerSpy = vi.fn();
    const impoliteAnswerSpy = vi.fn();

    const polite = new StudyPeerConnection({
      localPeerId: 'peer_aaa',
      remotePeerId: 'peer_bbb',
      peerConnectionFactory: () => politeMock as unknown as RTCPeerConnection,
      callbacks: {
        onSignalOffer: vi.fn(),
        onSignalAnswer: politeAnswerSpy,
        onSignalIce: vi.fn(),
        onStateChange: vi.fn(),
        onRemoteAudioStream: vi.fn(),
        onDataChannel: vi.fn(),
      },
    });

    const impolite = new StudyPeerConnection({
      localPeerId: 'peer_bbb',
      remotePeerId: 'peer_aaa',
      peerConnectionFactory: () => impoliteMock as unknown as RTCPeerConnection,
      callbacks: {
        onSignalOffer: vi.fn(),
        onSignalAnswer: impoliteAnswerSpy,
        onSignalIce: vi.fn(),
        onStateChange: vi.fn(),
        onRemoteAudioStream: vi.fn(),
        onDataChannel: vi.fn(),
      },
    });

    // Only impolite peer creates the DataChannels (page-transfer, durable study-ink, ephemeral study-pointer)
    expect(impoliteMock.createdChannels).toEqual([
      'page-transfer',
      'study-ink',
      'study-pointer',
    ]);
    expect(politeMock.createdChannels).toEqual([]);

    // Both peers enter have-local-offer simultaneously (glare / collision)
    politeMock.signalingState = 'have-local-offer';
    impoliteMock.signalingState = 'have-local-offer';

    // Polite peer rolls back and answers
    await polite.handleRemoteOffer('v=0\r\ns=remote-offer\r\n');
    expect(politeMock.rollbackSpy).toHaveBeenCalledTimes(1);
    expect(politeAnswerSpy).toHaveBeenCalledTimes(1);

    // Impolite peer ignores colliding offer
    await impolite.handleRemoteOffer('v=0\r\ns=remote-offer\r\n');
    expect(impoliteMock.rollbackSpy).not.toHaveBeenCalled();
    expect(impoliteAnswerSpy).not.toHaveBeenCalled();

    polite.close();
    impolite.close();
  });

  it('persists mute choice across ICE reconnects and never auto-unmutes', async () => {
    const mockPc = new MockRTCPeerConnection();
    const fakeTrack = { enabled: true } as MediaStreamTrack;

    const peer = new StudyPeerConnection({
      localPeerId: 'peer_bbb',
      remotePeerId: 'peer_aaa',
      initialMuted: true,
      peerConnectionFactory: () => mockPc as unknown as RTCPeerConnection,
      callbacks: {
        onSignalOffer: vi.fn(),
        onSignalAnswer: vi.fn(),
        onSignalIce: vi.fn(),
        onStateChange: vi.fn(),
        onRemoteAudioStream: vi.fn(),
        onDataChannel: vi.fn(),
      },
    });

    // Attaching track while muted must keep track.enabled === false
    await peer.setLocalAudioTrack(fakeTrack);
    expect(fakeTrack.enabled).toBe(false);
    expect(peer.isMuted()).toBe(true);

    // User explicitly unmutes, then mutes again
    peer.setMuted(false);
    expect(fakeTrack.enabled).toBe(true);
    peer.setMuted(true);
    expect(fakeTrack.enabled).toBe(false);

    // Reconnect / ICE restart and transition to connected MUST keep track muted
    await peer.restartIce();
    mockPc.connectionState = 'connected';
    mockPc.onconnectionstatechange?.();
    expect(fakeTrack.enabled).toBe(false);
    expect(peer.isMuted()).toBe(true);

    peer.close();
  });
});
