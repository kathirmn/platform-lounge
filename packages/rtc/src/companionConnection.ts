import {
  COMPANION_CONTROL_CHANNEL_LABEL,
  COMPANION_TRANSFER_CHANNEL_LABEL,
  type IceCandidatePayload,
} from '@platform-lounge/protocol';
import { DEFAULT_STUN_SERVERS, type PeerConnectionState } from './peerConnection.js';

export type CompanionLinkSide = 'owner' | 'companion';

export interface CompanionPeerConnectionCallbacks {
  onSignalOffer(remotePeerId: string, sdp: string): void;
  onSignalAnswer(remotePeerId: string, sdp: string): void;
  onSignalIce(remotePeerId: string, candidate: IceCandidatePayload): void;
  onStateChange(state: PeerConnectionState): void;
  onRemoteVideoStream?(stream: MediaStream): void;
  onControlChannel(channel: RTCDataChannel): void;
  onTransferChannel?(channel: RTCDataChannel): void;
}

export interface CompanionPeerConnectionOptions {
  readonly side: CompanionLinkSide;
  readonly remotePeerId: string;
  readonly iceServers?: readonly RTCIceServer[];
  readonly callbacks: CompanionPeerConnectionCallbacks;
  readonly peerConnectionFactory?: (config: RTCConfiguration) => RTCPeerConnection;
}

/**
 * Dedicated private 1-to-1 VIDEO-ONLY WebRTC link between an owner's laptop
 * and their paired companion phone.
 *
 * Audio Hard Rule:
 * - Zero audio transceivers, zero audio tracks, zero audio playback.
 * - Owner creates the ordered `companion-control` and `companion-transfer` DataChannels and initiates the offer.
 * - Companion attaches only its video track and answers.
 */
export class CompanionPeerConnection {
  public readonly side: CompanionLinkSide;
  public readonly remotePeerId: string;

  private readonly pc: RTCPeerConnection;
  private readonly callbacks: CompanionPeerConnectionCallbacks;
  private readonly pendingIce: IceCandidatePayload[] = [];
  private controlChannel: RTCDataChannel | null = null;
  private transferChannel: RTCDataChannel | null = null;
  private videoSender: RTCRtpSender | null = null;
  private state: PeerConnectionState = 'idle';
  private closed = false;

  constructor(options: CompanionPeerConnectionOptions) {
    this.side = options.side;
    this.remotePeerId = options.remotePeerId;
    this.callbacks = options.callbacks;

    const config: RTCConfiguration = {
      iceServers: [...(options.iceServers ?? DEFAULT_STUN_SERVERS)],
      iceCandidatePoolSize: 2,
    };

    const factory =
      options.peerConnectionFactory ?? ((cfg: RTCConfiguration) => new RTCPeerConnection(cfg));
    this.pc = factory(config);
    this.bindEvents();

    if (this.side === 'owner') {
      // Receive video only from companion — zero audio.
      if (typeof this.pc.addTransceiver === 'function') {
        this.pc.addTransceiver('video', { direction: 'recvonly' });
      }
      const control = this.pc.createDataChannel(COMPANION_CONTROL_CHANNEL_LABEL, {
        ordered: true,
      });
      this.attachControlChannel(control);

      const transfer = this.pc.createDataChannel(COMPANION_TRANSFER_CHANNEL_LABEL, {
        ordered: true,
      });
      this.attachTransferChannel(transfer);
    }

    this.setState('connecting');
  }

  public getState(): PeerConnectionState {
    return this.state;
  }

  public getControlChannel(): RTCDataChannel | null {
    return this.controlChannel;
  }

  public getTransferChannel(): RTCDataChannel | null {
    return this.transferChannel;
  }

  /**
   * Companion attaches its video-only camera track before answering.
   * Rejects non-video tracks to enforce the audio hard rule.
   */
  public attachLocalVideoTrack(track: MediaStreamTrack, stream: MediaStream): void {
    if (this.closed) {
      return;
    }
    if (track.kind !== 'video') {
      throw new Error('CompanionPeerConnection forbids audio tracks.');
    }
    this.videoSender = this.pc.addTrack(track, stream);
  }

  /**
   * Phase 4B hardware safety: stops forwarding live camera video to the owner
   * when entering Sketch Pad mode without tearing down the DataChannels.
   */
  public async suspendVideoForwarding(): Promise<void> {
    if (this.closed || !this.videoSender || typeof this.videoSender.replaceTrack !== 'function') {
      return;
    }
    await this.videoSender.replaceTrack(null);
  }

  /**
   * Resumes forwarding the companion camera video track when returning from Sketch Pad mode.
   */
  public async resumeVideoForwarding(track: MediaStreamTrack): Promise<void> {
    if (this.closed) {
      return;
    }
    if (track.kind !== 'video') {
      throw new Error('CompanionPeerConnection forbids audio tracks.');
    }
    if (!this.videoSender || typeof this.videoSender.replaceTrack !== 'function') {
      return;
    }
    await this.videoSender.replaceTrack(track);
  }

  /**
   * Owner initiates the video-only offer once companion-paired arrives.
   */
  public async startOffer(): Promise<void> {
    if (this.closed || this.side !== 'owner') {
      return;
    }
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    if (this.pc.localDescription?.sdp) {
      this.callbacks.onSignalOffer(this.remotePeerId, this.pc.localDescription.sdp);
    }
  }

  public async handleRemoteOffer(sdp: string): Promise<void> {
    if (this.closed || this.side !== 'companion') {
      return;
    }
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    await this.flushPendingIce();
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    if (this.pc.localDescription?.sdp) {
      this.callbacks.onSignalAnswer(this.remotePeerId, this.pc.localDescription.sdp);
    }
  }

  public async handleRemoteAnswer(sdp: string): Promise<void> {
    if (this.closed || this.side !== 'owner') {
      return;
    }
    if (this.pc.signalingState !== 'have-local-offer') {
      return;
    }
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    await this.flushPendingIce();
  }

  public async handleRemoteIce(candidate: IceCandidatePayload): Promise<void> {
    if (this.closed) {
      return;
    }
    if (!this.pc.remoteDescription) {
      this.pendingIce.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate({
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid ?? undefined,
        sdpMLineIndex: candidate.sdpMLineIndex ?? undefined,
        usernameFragment: candidate.usernameFragment ?? undefined,
      });
    } catch {
      // Ignore stale candidates.
    }
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      this.controlChannel?.close();
    } catch {
      // Ignore close errors.
    }
    this.controlChannel = null;
    try {
      this.transferChannel?.close();
    } catch {
      // Ignore close errors.
    }
    this.transferChannel = null;
    try {
      this.pc.close();
    } catch {
      // Ignore close errors.
    }
    this.setState('disconnected');
  }

  private bindEvents(): void {
    this.pc.onicecandidate = (event) => {
      if (this.closed || !event.candidate) {
        return;
      }
      const c = event.candidate;
      this.callbacks.onSignalIce(this.remotePeerId, {
        candidate: c.candidate,
        sdpMid: c.sdpMid ?? null,
        sdpMLineIndex: c.sdpMLineIndex ?? null,
        usernameFragment: c.usernameFragment ?? null,
      });
    };

    this.pc.ontrack = (event) => {
      if (this.closed || event.track.kind !== 'video') {
        return;
      }
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      this.callbacks.onRemoteVideoStream?.(stream);
    };

    this.pc.ondatachannel = (event) => {
      if (this.closed) {
        return;
      }
      if (event.channel.label === COMPANION_CONTROL_CHANNEL_LABEL) {
        this.attachControlChannel(event.channel);
      } else if (event.channel.label === COMPANION_TRANSFER_CHANNEL_LABEL) {
        this.attachTransferChannel(event.channel);
      }
    };

    this.pc.onconnectionstatechange = () => this.syncState();
    this.pc.oniceconnectionstatechange = () => this.syncState();
  }

  private attachControlChannel(channel: RTCDataChannel): void {
    this.controlChannel = channel;
    this.callbacks.onControlChannel(channel);
  }

  private attachTransferChannel(channel: RTCDataChannel): void {
    this.transferChannel = channel;
    channel.binaryType = 'arraybuffer';
    this.callbacks.onTransferChannel?.(channel);
  }

  private async flushPendingIce(): Promise<void> {
    while (this.pendingIce.length > 0 && !this.closed) {
      const next = this.pendingIce.shift();
      if (!next) {
        break;
      }
      try {
        await this.pc.addIceCandidate({
          candidate: next.candidate,
          sdpMid: next.sdpMid ?? undefined,
          sdpMLineIndex: next.sdpMLineIndex ?? undefined,
          usernameFragment: next.usernameFragment ?? undefined,
        });
      } catch {
        // Ignore stale candidates.
      }
    }
  }

  private syncState(): void {
    if (this.closed) {
      return;
    }
    const conn = this.pc.connectionState;
    const ice = this.pc.iceConnectionState;
    if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
      this.setState('connected');
      return;
    }
    if (conn === 'failed' || ice === 'failed') {
      this.setState('failed');
      return;
    }
    if (conn === 'disconnected' || ice === 'disconnected') {
      this.setState('reconnecting');
      return;
    }
    if (conn === 'closed' || ice === 'closed') {
      this.setState('disconnected');
      return;
    }
    this.setState('connecting');
  }

  private setState(next: PeerConnectionState): void {
    if (this.state === next) {
      return;
    }
    this.state = next;
    this.callbacks.onStateChange(next);
  }
}
