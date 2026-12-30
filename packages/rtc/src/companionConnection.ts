import { monitorLink } from './monitor.js';
import { adaptPreview, type LinkSample } from './lanTurbo.js';
import {
  COMPANION_CONTROL_CHANNEL_LABEL,
  COMPANION_TRANSFER_CHANNEL_LABEL,
  type IceCandidatePayload,
  type TurnFallbackReason,
} from '@platform-lounge/protocol';
import { TurnRecovery, type RelayCredentials, type RelayNotice } from './turnRecovery.js';
import { DEFAULT_STUN_SERVERS, type PeerConnectionState } from './peerConnection.js';

export type CompanionLinkSide = 'owner' | 'companion';

export interface CompanionDiagnostics {
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  iceGatheringState: RTCIceGatheringState;
}

export interface CompanionPeerConnectionCallbacks {
  onDiagnostics?(states: CompanionDiagnostics): void;
  onSample?(sample: LinkSample): void;
  onTurnRequest?(remotePeerId: string, reason: TurnFallbackReason): void;
  onRelayNotice?(notice: RelayNotice | null): void;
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
  readonly directGraceMs?: number;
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
  private adapt?: ReturnType<typeof adaptPreview>;
  private videoTrack: MediaStreamTrack | null = null;
  private live = false;
  private stopMonitor?: () => void;
  private readonly recovery: TurnRecovery;
  private closed = false;
  private operations = Promise.resolve();
  private waitingForAnswer = false;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(options: CompanionPeerConnectionOptions) {
    this.side = options.side;
    this.remotePeerId = options.remotePeerId;
    this.callbacks = options.callbacks;

    const directServers = options.iceServers ?? [
      ...DEFAULT_STUN_SERVERS,
      { urls: 'stun:stun.l.google.com:19302' },
    ];
    const config: RTCConfiguration = {
      iceServers: [...directServers],
      // Keep candidate pooling off: Chromium can trickle pooled candidates under a stale
      // ICE ufrag, which leaves one side of the link stuck in "checking".
    };

    const factory =
      options.peerConnectionFactory ?? ((cfg: RTCConfiguration) => new RTCPeerConnection(cfg));
    this.pc = factory(config);
    this.recovery = new TurnRecovery({
      pc: this.pc,
      directServers,
      directGraceMs: options.directGraceMs,
      request: (reason) => this.callbacks.onTurnRequest?.(this.remotePeerId, reason),
      restart: () => {
        // The laptop is always the offerer. The phone re-gathers when it answers.
        if (this.side !== 'owner') return;
        // An unanswered direct offer must not block the relay attempt.
        this.waitingForAnswer = false;
        this.pc.restartIce?.();
        void this.startOffer(true);
      },
      onNotice: (notice) => this.callbacks.onRelayNotice?.(notice),
    });
    this.bindEvents();
    if (options.callbacks.onSample) {
      this.stopMonitor = monitorLink(this.pc, (sample) => {
        this.recovery.setRelayed(sample.route === 'relayed');
        options.callbacks.onSample?.(sample);
        this.adapt?.(sample);
        if (this.side === 'owner' && this.controlChannel?.readyState === 'open' &&
            (sample.freeze || (sample.loss ?? 0) > 0.03)) {
          this.controlChannel.send('preview-pressure');
        }
      });
    }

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

    this.beginAttempt();
  }

  public getState(): PeerConnectionState {
    return this.state;
  }

  public reportPreviewPressure(): void {
    this.adapt?.({ route: 'unverified', freeze: true });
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
    this.bindPreview(track);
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
    // A phone may have to reopen its camera after the browser was in the background.
    if (track !== this.videoTrack) this.bindPreview(track);
    await this.videoSender.replaceTrack(track);
  }

  /** Phone side: capture at live desk detail and frame rate while classmates are watching. */
  public setLiveDesk(live: boolean): void {
    this.live = live;
    this.adapt?.setLive(live);
  }

  private bindPreview(track: MediaStreamTrack): void {
    if ('contentHint' in track) track.contentHint = 'detail';
    this.videoTrack = track;
    this.adapt = adaptPreview(track);
    this.adapt.setLive(this.live);
  }

  /**
   * Owner initiates the video-only offer once companion-paired arrives.
   */
  public startOffer(restart = false): Promise<void> {
    if (this.side !== 'owner' || this.closed || this.waitingForAnswer) {
      return Promise.resolve();
    }
    this.waitingForAnswer = true;
    this.beginAttempt();
    return this.enqueue(async () => {
      if (this.pc.signalingState === 'have-local-offer') {
        await this.pc.setLocalDescription({ type: 'rollback' });
      }
      const offer = await this.pc.createOffer({ iceRestart: restart });
      await this.pc.setLocalDescription(offer);
      if (!this.closed && this.pc.localDescription?.sdp) {
        this.callbacks.onSignalOffer(this.remotePeerId, this.pc.localDescription.sdp);
      }
    });
  }

  public applyTurnCredentials(credentials: RelayCredentials): void {
    this.recovery.applyCredentials(credentials);
  }

  public denyTurn(message: string): void {
    this.recovery.deny(message);
  }

  /** Drops relay servers for a fresh direct attempt. The laptop also sends the new offer. */
  public retryDirect(): void {
    if (this.closed) return;
    this.recovery.resetToDirect();
    void this.startOffer(true);
  }

  public handleRemoteOffer(sdp: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.side !== 'companion') return;
      this.beginAttempt();
      await this.pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushPendingIce();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      if (!this.closed && this.pc.localDescription?.sdp) {
        this.callbacks.onSignalAnswer(this.remotePeerId, this.pc.localDescription.sdp);
        this.checkRetainedConnection();
      }
    });
  }

  public handleRemoteAnswer(sdp: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.side !== 'owner' || this.pc.signalingState !== 'have-local-offer') return;
      await this.pc.setRemoteDescription({ type: 'answer', sdp });
      this.waitingForAnswer = false;
      await this.flushPendingIce();
      this.checkRetainedConnection();
    });
  }

  public handleRemoteIce(candidate: IceCandidatePayload): Promise<void> {
    return this.enqueue(async () => {
      this.pendingIce.push(candidate);
      // During an ICE restart remoteDescription may still be the previous answer.
      if (this.pc.remoteDescription && !this.waitingForAnswer) {
        await this.flushPendingIce();
      }
    });
  }

  // WebSocket messages are ordered, but their async browser operations can overlap.
  private enqueue(operation: () => Promise<void>): Promise<void> {
    this.operations = this.operations.then(async () => {
      if (!this.closed) await operation();
    }).catch(() => {
      if (!this.closed) this.failAttempt();
    });
    return this.operations;
  }

  private beginAttempt(): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.failAttempt(), 30000);
    this.setState('connecting');
  }

  private failAttempt(): void {
    clearTimeout(this.deadline);
    this.waitingForAnswer = false;
    this.setState('failed');
  }

  public getDiagnostics(): CompanionDiagnostics {
    const { connectionState, iceConnectionState, iceGatheringState } = this.pc;
    return { connectionState, iceConnectionState, iceGatheringState };
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.recovery.close();
    this.stopMonitor?.();
    clearTimeout(this.deadline);
    this.pendingIce.length = 0;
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

    this.pc.onicegatheringstatechange = () => {
      if (!this.closed) this.callbacks.onDiagnostics?.(this.getDiagnostics());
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

  // A successful restart can retain a working transport without another state event.
  private checkRetainedConnection(): void {
    if (this.pc.connectionState === 'connected' &&
        ['connected', 'completed'].includes(this.pc.iceConnectionState)) {
      this.syncState();
    }
  }

  private syncState(): void {
    if (this.closed) {
      return;
    }
    this.callbacks.onDiagnostics?.(this.getDiagnostics());
    const conn = this.pc.connectionState;
    const ice = this.pc.iceConnectionState;
    if (conn === 'failed' || ice === 'failed') {
      this.failAttempt();
      return;
    }
    if (conn === 'disconnected' || ice === 'disconnected' || conn === 'closed' || ice === 'closed') {
      this.setState('disconnected');
      return;
    }
    if (conn === 'connected' && (ice === 'connected' || ice === 'completed')) {
      clearTimeout(this.deadline);
      this.setState('connected');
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
    if (next === 'connected') this.recovery.connected();
    else if (next === 'failed') this.recovery.failed();
    else this.recovery.interrupted();
  }
}
