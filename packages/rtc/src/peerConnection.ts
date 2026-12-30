import { HangoutLink } from './hangout.js';
import { monitorLink } from './monitor.js';
import type { LinkSample } from './lanTurbo.js';
import type { LiveDeskLink, LiveDeskQuality } from './liveDesk.js';
import { INK_CHANNEL_LABEL, POINTER_CHANNEL_LABEL } from '@platform-lounge/ink';
import type { IceCandidatePayload, TurnFallbackReason } from '@platform-lounge/protocol';
import { TurnRecovery, type RelayCredentials, type RelayNotice } from './turnRecovery.js';

export const DEFAULT_STUN_SERVERS: readonly RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export const PAGE_TRANSFER_CHANNEL_LABEL = 'page-transfer';
export const OPUS_TARGET_BITRATE_BPS = 32_000;

export type PeerConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed';

export type NegotiationRole = 'polite' | 'impolite';

/**
 * Deterministically assigns perfect-negotiation roles from sorted peer IDs.
 * The lexicographically smaller peerId is polite and yields on offer collisions.
 */
export function selectNegotiationRole(
  localPeerId: string,
  remotePeerId: string
): NegotiationRole {
  if (!localPeerId || !remotePeerId || localPeerId === remotePeerId) {
    throw new Error('Local and remote peer IDs must be distinct non-empty strings.');
  }
  return localPeerId.localeCompare(remotePeerId) < 0 ? 'polite' : 'impolite';
}

/**
 * Hints mono Opus at ~32 kbps (within 24–40 kbps target) in SDP when Opus is present.
 * Leaves non-Opus or minimal SDPs untouched.
 */
export function preferMonoOpusSdp(sdp: string): string {
  const opusMatch = /a=rtpmap:(\d+)\s+opus\/48000\/2/i.exec(sdp);
  if (!opusMatch?.[1]) {
    return sdp;
  }
  const pt = opusMatch[1];
  const fmtpRegex = new RegExp(`(a=fmtp:${pt}\\s+)([^\\r\\n]+)`, 'i');
  if (fmtpRegex.test(sdp)) {
    return sdp.replace(fmtpRegex, (_full, prefix: string, params: string) => {
      const additions: string[] = [];
      if (!/stereo=/i.test(params)) additions.push('stereo=0');
      if (!/sprop-stereo=/i.test(params)) additions.push('sprop-stereo=0');
      if (!/maxaveragebitrate=/i.test(params)) {
        additions.push(`maxaveragebitrate=${OPUS_TARGET_BITRATE_BPS}`);
      }
      if (!/useinbandfec=/i.test(params)) additions.push('useinbandfec=1');
      return additions.length > 0 ? `${prefix}${params};${additions.join(';')}` : `${prefix}${params}`;
    });
  }
  return sdp.replace(
    new RegExp(`(a=rtpmap:${pt}\\s+opus/48000/2\\r?\\n)`, 'i'),
    `$1a=fmtp:${pt} minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;maxaveragebitrate=${OPUS_TARGET_BITRATE_BPS}\r\n`
  );
}

/** Offers only VP8 and baseline H.264. A full codec list can exceed the signaling SDP limit. */
function preferCompactVideoCodecs(transceiver: RTCRtpTransceiver): void {
  if (typeof RTCRtpSender === 'undefined' || typeof transceiver.setCodecPreferences !== 'function') {
    return;
  }
  const codecs = RTCRtpSender.getCapabilities?.('video')?.codecs ?? [];
  const h264 = codecs.find(
    (c) => c.mimeType === 'video/H264' && /packetization-mode=1/.test(c.sdpFmtpLine ?? '') &&
      /profile-level-id=42e0/i.test(c.sdpFmtpLine ?? '')
  );
  const compact = codecs.filter((c) => c === h264 || c.mimeType === 'video/VP8' || c.mimeType === 'video/rtx');
  if (!compact.some((c) => c.mimeType !== 'video/rtx')) return;
  try {
    transceiver.setCodecPreferences(compact);
  } catch {
    // Keep the browser's own list.
  }
}

/**
 * Configures RTCRtpSender audio bitrate to target mono Opus 24–40 kbps where supported.
 */
export async function configureAudioSenderParameters(sender: RTCRtpSender): Promise<void> {
  if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return;
  }
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    const primary = params.encodings[0];
    if (primary) {
      primary.maxBitrate = OPUS_TARGET_BITRATE_BPS;
      // Voice always goes ahead of live desk video.
      primary.priority = 'high';
      primary.networkPriority = 'high';
    }
    await sender.setParameters(params);
  } catch {
    // Gracefully tolerate browser sender parameter restrictions.
  }
}

export interface StudyPeerConnectionCallbacks {
  onSample?(sample: LinkSample): void;
  onTurnRequest?(remotePeerId: string, reason: TurnFallbackReason): void;
  onRelayNotice?(remotePeerId: string, notice: RelayNotice | null): void;
  onSignalOffer(remotePeerId: string, sdp: string): void;
  onSignalAnswer(remotePeerId: string, sdp: string): void;
  onSignalIce(remotePeerId: string, candidate: IceCandidatePayload): void;
  onStateChange(remotePeerId: string, state: PeerConnectionState): void;
  onRemoteAudioStream(remotePeerId: string, stream: MediaStream): void;
  onRemoteLiveDesk?(remotePeerId: string, stream: MediaStream): void;
  onDataChannel(remotePeerId: string, channel: RTCDataChannel): void;
  onInkChannel?(remotePeerId: string, channel: RTCDataChannel): void;
  onPointerChannel?(remotePeerId: string, channel: RTCDataChannel): void;
}

export interface StudyPeerConnectionOptions {
  readonly localPeerId: string;
  readonly remotePeerId: string;
  readonly iceServers?: readonly RTCIceServer[];
  readonly callbacks: StudyPeerConnectionCallbacks;
  readonly peerConnectionFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  readonly initialMuted?: boolean;
  readonly directGraceMs?: number;
}

/**
 * Manages a single peer-to-peer RTCPeerConnection for Study Mode:
 * - Deterministic perfect negotiation (polite/impolite)
 * - Trickled ICE over direct host + Cloudflare STUN
 * - Reliable ordered DataChannel for 16 KiB chunked page delivery
 * - Reliable ordered DataChannel (`study-ink`) for durable committed strokes & undos
 * - Unreliable unordered DataChannel (`study-pointer`) for ephemeral fading pointers
 * - Audio transceiver with mute state persisted across reconnects (never auto-unmutes)
 */
export class StudyPeerConnection implements LiveDeskLink {
  public readonly localPeerId: string;
  public readonly remotePeerId: string;
  public readonly role: NegotiationRole;

  private readonly pc: RTCPeerConnection;
  private readonly callbacks: StudyPeerConnectionCallbacks;
  public readonly hangout: HangoutLink;
  private audioSender: RTCRtpSender | null = null;
  private readonly pendingIce: IceCandidatePayload[] = [];

  private dataChannel: RTCDataChannel | null = null;
  private inkChannel: RTCDataChannel | null = null;
  private pointerChannel: RTCDataChannel | null = null;
  private liveDesk: RTCRtpTransceiver | null = null;
  private localAudioTrack: MediaStreamTrack | null = null;
  private muted: boolean;
  private state: PeerConnectionState = 'idle';
  private makingOffer = false;
  private ignoreOffer = false;
  private isSettingRemoteAnswerPending = false;
  private stopMonitor?: () => void;
  private readonly recovery: TurnRecovery;
  private closed = false;

  constructor(options: StudyPeerConnectionOptions) {
    this.localPeerId = options.localPeerId;
    this.remotePeerId = options.remotePeerId;
    this.role = selectNegotiationRole(options.localPeerId, options.remotePeerId);
    this.callbacks = options.callbacks;
    this.muted = options.initialMuted ?? true;

    const directServers = options.iceServers ?? DEFAULT_STUN_SERVERS;
    const config: RTCConfiguration = {
      iceServers: [...directServers],
      // Keep candidate pooling off: Chromium can trickle pooled candidates under a stale
      // ICE ufrag, which leaves one side of the link stuck in "checking".
    };

    const factory =
      options.peerConnectionFactory ?? ((cfg: RTCConfiguration) => new RTCPeerConnection(cfg));
    this.pc = factory(config);
    this.hangout = new HangoutLink(this.pc);

    // Prepare audio transceiver with NO track so getUserMedia is never called on room entry.
    if (!this.isPolite && typeof this.pc.addTransceiver === 'function') {
      const transceiver = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.audioSender = transceiver.sender;
    }

    this.recovery = new TurnRecovery({
      pc: this.pc,
      directServers,
      directGraceMs: options.directGraceMs,
      request: (reason) => this.callbacks.onTurnRequest?.(this.remotePeerId, reason),
      restart: () => {
        // Only the designated offerer restarts. The other end re-gathers when it answers.
        if (!this.isPolite) this.restartWithOffer();
      },
      onNotice: (notice) => this.callbacks.onRelayNotice?.(this.remotePeerId, notice),
    });

    this.bindPeerEvents();
    if (options.callbacks.onSample) {
      this.stopMonitor = monitorLink(this.pc, (sample) => {
        this.hangout.sample(sample);
        this.recovery.setRelayed(sample.route === 'relayed');
        options.callbacks.onSample?.(sample);
      });
    }

    // Impolite peer deterministically creates the page transfer, durable ink, and ephemeral pointer channels.
    if (this.role === 'impolite') {
      const channel = this.pc.createDataChannel(PAGE_TRANSFER_CHANNEL_LABEL, {
        ordered: true,
      });
      this.attachDataChannel(channel);

      const ink = this.pc.createDataChannel(INK_CHANNEL_LABEL, {
        ordered: true,
      });
      this.attachInkChannel(ink);

      const pointer = this.pc.createDataChannel(POINTER_CHANNEL_LABEL, {
        ordered: false,
        maxRetransmits: 0,
      });
      this.attachPointerChannel(pointer);
    }

    this.setState('connecting');
  }

  public get isPolite(): boolean {
    return this.role === 'polite';
  }

  public enableHangout() {
    if (!this.closed) this.hangout.enable(!this.isPolite, preferCompactVideoCodecs);
  }

  public diagnosticStates() {
    return {
      connectionState: this.pc.connectionState,
      iceConnectionState: this.pc.iceConnectionState,
      dataChannelState: this.dataChannel?.readyState ?? 'closed',
    };
  }

  public getState(): PeerConnectionState {
    return this.state;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public getDataChannel(): RTCDataChannel | null {
    return this.dataChannel;
  }

  public getInkChannel(): RTCDataChannel | null {
    return this.inkChannel;
  }

  public getPointerChannel(): RTCDataChannel | null {
    return this.pointerChannel;
  }

  public async getStats(): Promise<RTCStatsReport | null> {
    if (this.closed || typeof this.pc.getStats !== 'function') {
      return null;
    }
    return this.pc.getStats();
  }

  /**
   * Attaches a user-approved local microphone track and enforces current mute state.
   * Never calls getUserMedia internally.
   */
  public async setLocalAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    if (this.closed) {
      return;
    }
    this.localAudioTrack = track;
    if (this.localAudioTrack) {
      this.localAudioTrack.enabled = !this.muted;
    }
    if (this.audioSender && typeof this.audioSender.replaceTrack === 'function') {
      await this.audioSender.replaceTrack(track);
      if (track) {
        await configureAudioSenderParameters(this.audioSender);
      }
    }
  }

  /**
   * Persists the user's mute choice. Never auto-unmutes on reconnect.
   */
  public setMuted(nextMuted: boolean): void {
    this.muted = nextMuted;
    if (this.localAudioTrack) {
      this.localAudioTrack.enabled = !this.muted;
    }
  }

  /**
   * Triggers ICE restart on reconnect while strictly preserving mute state.
   */
  public async restartIce(): Promise<void> {
    if (this.closed) {
      return;
    }
    // Enforce mute persistence on reconnect — never auto-unmute.
    if (this.localAudioTrack) {
      this.localAudioTrack.enabled = !this.muted;
    }
    this.setState('reconnecting');
    if (typeof this.pc.restartIce === 'function') {
      this.pc.restartIce();
    }
    if (this.role === 'impolite') {
      await this.makeAndSendOffer(true);
    }
  }

  /**
   * Starts or stops forwarding the live desk on this link. Stopping detaches the camera first,
   * so no further frame leaves this device while the change is still being negotiated.
   */
  public async setLiveDeskTrack(track: MediaStreamTrack | null): Promise<void> {
    if (this.closed || (!track && !this.liveDesk)) return;
    if (track && track.kind !== 'video') throw new Error('Live desk accepts only a video track.');
    if (!this.liveDesk) {
      this.liveDesk = this.pc.addTransceiver(track!, { direction: 'sendonly' });
      preferCompactVideoCodecs(this.liveDesk);
      return;
    }
    const replaced = this.liveDesk.sender.replaceTrack(track);
    this.liveDesk.direction = track ? 'sendonly' : 'inactive';
    await replaced.catch(() => undefined);
  }

  public async setLiveDeskQuality(quality: LiveDeskQuality): Promise<void> {
    const sender = this.liveDesk?.sender;
    if (this.closed || !sender?.track) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      const source = sender.track.getSettings?.().height ?? quality.height;
      Object.assign(params.encodings[0]!, {
        maxBitrate: quality.bitrate,
        maxFramerate: quality.fps,
        scaleResolutionDownBy: Math.max(1, source / quality.height),
        priority: 'low',
        networkPriority: 'low',
      });
      params.degradationPreference = 'maintain-resolution';
      await sender.setParameters(params);
    } catch {
      // Some browsers restrict sender parameters. Congestion control still applies.
    }
  }

  private restartWithOffer(): void {
    if (this.closed) return;
    this.pc.restartIce?.();
    void this.makeAndSendOffer(true);
  }

  /** Relay credentials for this link only. Mute state and open channels are untouched. */
  public applyTurnCredentials(credentials: RelayCredentials): void {
    this.recovery.applyCredentials(credentials);
  }

  public denyTurn(message: string): void {
    this.recovery.deny(message);
  }

  /** User asked to look for a direct route again. Either end may offer (perfect negotiation). */
  public retryDirect(): void {
    if (this.closed) return;
    this.recovery.resetToDirect();
    this.setState('reconnecting');
    if (!this.isPolite || this.pc.remoteDescription) this.restartWithOffer();
  }

  public async handleRemoteOffer(sdp: string): Promise<void> {
    if (this.closed) {
      return;
    }
    const readyForOffer =
      !this.makingOffer &&
      (this.pc.signalingState === 'stable' || this.isSettingRemoteAnswerPending);
    const offerCollision = !readyForOffer;

    this.ignoreOffer = !this.isPolite && offerCollision;
    if (this.ignoreOffer) {
      return;
    }

    try {
      if (offerCollision) {
        await Promise.all([
          this.pc.setLocalDescription({ type: 'rollback' }),
          this.pc.setRemoteDescription({ type: 'offer', sdp }),
        ]);
      } else {
        await this.pc.setRemoteDescription({ type: 'offer', sdp });
      }

      this.hangout.bindAnswer();
      // The answering browser creates a receiver for the offered audio m-line.
      // Reuse its sender instead of creating a second, unnegotiated transceiver.
      const audio = this.pc.getTransceivers?.().find((t) => t.receiver.track.kind === 'audio');
      if (audio && this.audioSender !== audio.sender) {
        audio.direction = 'sendrecv';
        this.audioSender = audio.sender;
        if (this.localAudioTrack) await this.setLocalAudioTrack(this.localAudioTrack);
      }
      await this.flushPendingIce();

      const answer = await this.pc.createAnswer();
      const tunedSdp = preferMonoOpusSdp(answer.sdp ?? '');
      await this.pc.setLocalDescription({ type: 'answer', sdp: tunedSdp });

      if (this.pc.localDescription?.sdp) {
        this.callbacks.onSignalAnswer(this.remotePeerId, this.pc.localDescription.sdp);
      }
      this.checkRetainedConnection();
    } catch {
      this.setState('failed');
    }
  }

  public async handleRemoteAnswer(sdp: string): Promise<void> {
    if (this.closed) {
      return;
    }
    if (this.pc.signalingState !== 'have-local-offer') {
      return;
    }
    this.isSettingRemoteAnswerPending = true;
    try {
      await this.pc.setRemoteDescription({ type: 'answer', sdp });
      await this.flushPendingIce();
      this.checkRetainedConnection();
    } finally {
      this.isSettingRemoteAnswerPending = false;
    }
  }

  public async handleRemoteIce(candidate: IceCandidatePayload): Promise<void> {
    if (this.closed || this.ignoreOffer) {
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
      if (!this.ignoreOffer) {
        // Ignore stale candidates from prior negotiation epochs.
      }
    }
  }

  public close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.hangout.close();
    this.recovery.close();
    this.stopMonitor?.();
    for (const ch of [this.dataChannel, this.inkChannel, this.pointerChannel]) {
      try {
        ch?.close();
      } catch {
        // Ignore close errors.
      }
    }
    this.dataChannel = null;
    this.inkChannel = null;
    this.pointerChannel = null;
    try {
      this.pc.close();
    } catch {
      // Ignore close errors.
    }
    this.setState('disconnected');
  }

  private bindPeerEvents(): void {
    this.pc.onnegotiationneeded = () => {
      // Only the channel creator initiates the mesh. Avoid simultaneous initial offers.
      // Afterwards only a live desk needs a new offer, from whichever end started it.
      if (!this.isPolite || (this.liveDesk && this.pc.remoteDescription)) {
        void this.makeAndSendOffer(false);
      }
    };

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
      if (this.closed) {
        return;
      }
      if (this.hangout.receive(event)) return;
      const stream = new MediaStream([event.track]);
      if (event.track.kind === 'video') {
        this.callbacks.onRemoteLiveDesk?.(this.remotePeerId, stream);
        return;
      }
      this.callbacks.onRemoteAudioStream(this.remotePeerId, stream);
    };

    this.pc.ondatachannel = (event) => {
      if (this.closed) {
        return;
      }
      if (event.channel.label === PAGE_TRANSFER_CHANNEL_LABEL) {
        this.attachDataChannel(event.channel);
      } else if (event.channel.label === INK_CHANNEL_LABEL) {
        this.attachInkChannel(event.channel);
      } else if (event.channel.label === POINTER_CHANNEL_LABEL) {
        this.attachPointerChannel(event.channel);
      }
    };

    this.pc.onconnectionstatechange = () => {
      this.syncConnectionState();
    };

    this.pc.oniceconnectionstatechange = () => {
      this.syncConnectionState();
    };
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.dataChannel = channel;
    channel.binaryType = 'arraybuffer';
    this.callbacks.onDataChannel(this.remotePeerId, channel);
  }

  private attachInkChannel(channel: RTCDataChannel): void {
    this.inkChannel = channel;
    this.callbacks.onInkChannel?.(this.remotePeerId, channel);
  }

  private attachPointerChannel(channel: RTCDataChannel): void {
    this.pointerChannel = channel;
    this.callbacks.onPointerChannel?.(this.remotePeerId, channel);
  }

  private async makeAndSendOffer(iceRestart: boolean): Promise<void> {
    if (this.closed || this.makingOffer) {
      return;
    }
    this.makingOffer = true;
    try {
      const offer = await this.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      const tunedSdp = preferMonoOpusSdp(offer.sdp ?? '');
      await this.pc.setLocalDescription({ type: 'offer', sdp: tunedSdp });
      if (this.pc.localDescription?.sdp) {
        this.callbacks.onSignalOffer(this.remotePeerId, this.pc.localDescription.sdp);
      }
    } catch {
      // A live desk offer that lost to the other end's offer must not mark a working link failed.
      if (this.pc.connectionState !== 'connected') this.setState('failed');
    } finally {
      this.makingOffer = false;
    }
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

  // An ICE restart can keep a working transport without firing another state event.
  private checkRetainedConnection(): void {
    if (this.pc.connectionState === 'connected') this.syncConnectionState();
  }

  private syncConnectionState(): void {
    if (this.closed) {
      return;
    }
    const connState = this.pc.connectionState;
    const iceState = this.pc.iceConnectionState;

    if (connState === 'failed' || iceState === 'failed') {
      this.setState('failed');
      return;
    }
    if (connState === 'disconnected' || iceState === 'disconnected') {
      this.setState('reconnecting');
      return;
    }
    if (connState === 'closed' || iceState === 'closed') {
      this.setState('disconnected');
      return;
    }
    if (connState === 'connected' || iceState === 'connected' || iceState === 'completed') {
      // Re-assert mute state on every transition to connected.
      if (this.localAudioTrack) {
        this.localAudioTrack.enabled = !this.muted;
      }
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
    this.callbacks.onStateChange(this.remotePeerId, next);
    if (next === 'connected') this.recovery.connected();
    else if (next === 'failed') this.recovery.failed();
    else this.recovery.interrupted();
  }
}
