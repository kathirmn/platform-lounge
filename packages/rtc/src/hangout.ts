import type { SocialKind } from '@platform-lounge/protocol';
import type { LinkSample } from './lanTurbo.js';

export type FaceQualityProfile = 'standard' | 'call';

export class FaceLadder {
  private since?: number;
  private last?: number;
  private bad = 0;
  private severe = 0;

  constructor(private readonly profile: FaceQualityProfile = 'standard') {}

  update(s: LinkSample, now: number): number {
    // Only real trouble may switch video off. Chrome also reports a bandwidth limit while its
    // estimate is still ramping up on a clean link; pausing for that restarts the ramp forever.
    const hard = (s.loss ?? 0) > 0.03 || s.limitation === 'cpu' ||
      (s.route === 'relayed' && (s.rttMs ?? 0) > 180);
    const pressure = hard || s.freeze || s.limitation === 'bandwidth';
    this.bad = pressure ? this.bad + 1 : 0;
    this.severe = hard ? this.severe + 1 : 0;
    const healthy = !pressure && s.route === 'likely-local' && (s.loss ?? 1) < 0.01 &&
      (s.rttMs ?? Infinity) < 30 && (!s.limitation || s.limitation === 'none');
    if (!healthy || now - (this.last ?? now) > 3500) this.since = undefined;
    this.last = now;
    if (healthy) this.since ??= now;

    if (this.profile === 'call') {
      if (this.severe >= 3) return 0;
      if (this.bad >= 2) return 180;
      if (pressure) return 360;
      return this.since !== undefined && now - this.since >= 15000 ? 1080 : 720;
    }

    if (this.severe >= 2) return 0;
    if (pressure) return 180;
    return this.since !== undefined && now - this.since >= 15000 ? 720 : 360;
  }
}

type Slot = 'face' | 'screen' | 'tab';
type Channels = Record<SocialKind | 'state' | 'watch', RTCDataChannel>;
export type MediaState = { muted: boolean; face: boolean };

// The mesh shares a single camera. Only raise capture cost when all paths qualify.
const consumers = new WeakMap<MediaStreamTrack, Set<HangoutLink>>();
const boosted = new WeakMap<MediaStreamTrack, number>();

export function watchScreen(stream: MediaStream, release: () => void) {
  const video = stream.getVideoTracks()[0]!;
  const stop = () => {
    video.onended = null;
    for (const track of stream.getTracks()) track.stop();
  };
  video.onended = () => { stop(); release(); };
  return stop;
}

export class HangoutLink {
  private tuneSource(track: MediaStreamTrack) {
    const links = consumers.get(track);
    if (!links?.size || track.readyState === 'ended') return;
    const targetHeight = Math.min(...[...links].map((link) => Math.max(360, link.height)));
    if (boosted.get(track) === targetHeight) return;
    boosted.set(track, targetHeight);
    if (typeof track.applyConstraints !== 'function') return;
    const width = targetHeight >= 1080 ? 1920 : targetHeight >= 720 ? 1280 : 640;
    const fps = targetHeight >= 1080 ? 30 : targetHeight >= 720 ? 24 : 15;
    const currentFacing = track.getSettings?.().facingMode;
    void track.applyConstraints({
      ...(currentFacing ? { facingMode: currentFacing } : {}),
      width: { ideal: width },
      height: { ideal: targetHeight },
      frameRate: { ideal: fps, max: 30 },
    }).then(() => links.forEach(link => link.applyFace())).catch(() => undefined);
  }

  private slots = new Map<Slot, RTCRtpTransceiver>();
  private channels?: Channels;
  private face: MediaStreamTrack | null = null;
  private display: MediaStream | null = null;
  private profile: FaceQualityProfile = 'standard';
  private ladder = new FaceLadder('standard');
  private height = 360;
  private muted = true;
  private streams = new Map<Slot, MediaStream>();
  onChange?: () => void;
  onSocial?: (kind: SocialKind, data: unknown) => void;
  onWatch?: (data: unknown) => void;
  onWatchOpen?: () => void;
  remote: MediaState = { muted: true, face: false };

  constructor(private readonly pc: RTCPeerConnection) {}

  setQualityProfile(profile: FaceQualityProfile) {
    if (this.profile === profile) return;
    this.profile = profile;
    this.ladder = new FaceLadder(profile);
    this.height = profile === 'call' ? 720 : 360;
    if (this.face) {
      this.tuneSource(this.face);
      this.applyFace();
    }
  }

  // Reserved negotiated IDs avoid data-channel glare and never touch Study channels.
  enable(offerer: boolean, compact: (t: RTCRtpTransceiver) => void) {
    if (this.channels) return;
    const chat = this.pc.createDataChannel('hangout-chat', { negotiated: true, id: 60 });
    const reaction = this.pc.createDataChannel('hangout-reaction', {
      negotiated: true, id: 62, ordered: false, maxRetransmits: 0,
    });
    const state = this.pc.createDataChannel('hangout-state', { negotiated: true, id: 64 });
    const watch = this.pc.createDataChannel('hangout-watch', {
      negotiated: true, id: 66, ordered: true,
    });
    this.channels = { 'hangout-chat': chat, 'hangout-reaction': reaction, state, watch };
    chat.onmessage = (e) => this.onSocial?.('hangout-chat', e.data);
    reaction.onmessage = (e) => this.onSocial?.('hangout-reaction', e.data);
    watch.onopen = () => this.onWatchOpen?.();
    watch.onmessage = (e) => this.onWatch?.(e.data);
    state.onopen = () => this.announce();
    state.onmessage = (e) => {
      if (typeof e.data !== 'string' || !/^[01]{2}$/.test(e.data)) return;
      this.remote = { muted: e.data[0] === '1', face: e.data[1] === '1' };
      this.onChange?.();
    };
    if (offerer) {
      for (const slot of ['face','screen','tab'] as const) {
        const t = this.pc.addTransceiver(slot === 'tab' ? 'audio' : 'video', { direction: 'sendrecv' });
        if (slot !== 'tab') compact(t);
        this.slots.set(slot, t);
      }
    }
  }

  // The second audio m-line terminates the three contiguous Hangout slots.
  bindAnswer() {
    if (this.slots.size) return;
    const all = this.pc.getTransceivers?.() ?? [];
    const tab = all.filter((t) => t.receiver.track.kind === 'audio')[1];
    if (!tab) return;
    const i = all.indexOf(tab);
    if (i < 3 || all[i-1]?.receiver.track.kind !== 'video' || all[i-2]?.receiver.track.kind !== 'video') return;
    this.slots.set('face', all[i-2]!);
    this.slots.set('screen', all[i-1]!);
    this.slots.set('tab', tab);
    for (const t of this.slots.values()) t.direction = 'sendrecv';
    this.applyFace();
    this.setDisplay(this.display);
  }

  receive(event: RTCTrackEvent) {
    this.bindAnswer();
    for (const [slot, t] of this.slots) {
      if (t !== event.transceiver) continue;
      this.streams.set(slot, new MediaStream([event.track]));
      this.onChange?.();
      return true;
    }
    return false;
  }

  stream(slot: Slot) { return this.streams.get(slot); }
  send(kind: SocialKind, raw: string) {
    const ch = this.channels?.[kind];
    if (ch?.readyState !== 'open' || ch.bufferedAmount > 32768) return;
    try { ch.send(raw); } catch { /* A closing link never queues social traffic. */ }
  }
  sendWatch(raw: string): boolean {
    const ch = this.channels?.watch;
    if (ch?.readyState !== 'open' || ch.bufferedAmount > 65536) return false;
    try {
      ch.send(raw);
      return true;
    } catch {
      return false;
    }
  }
  private announce() {
    const ch = this.channels?.state;
    if (ch?.readyState === 'open') ch.send((this.muted ? '1' : '0') + (this.face && this.height ? '1' : '0'));
  }
  setDisplay(stream: MediaStream | null) {
    if (this.display === stream && stream && this.slots.get('screen')?.sender.track === stream.getVideoTracks()[0]) return;
    this.display = stream;
    void this.slots.get('screen')?.sender.replaceTrack(stream?.getVideoTracks()[0] ?? null).catch(() => undefined);
    void this.slots.get('tab')?.sender.replaceTrack(stream?.getAudioTracks()[0] ?? null).catch(() => undefined);
  }
  setFace(track: MediaStreamTrack | null, muted: boolean) {
    this.muted = muted;
    if (track !== this.face) {
      if (this.face) {
        consumers.get(this.face)?.delete(this);
        this.tuneSource(this.face);
      }
      this.face = track;
      if (track) {
        const links = consumers.get(track) ?? new Set<HangoutLink>();
        links.add(this);
        consumers.set(track, links);
      }
      this.ladder = new FaceLadder(this.profile);
      this.height = this.profile === 'call' ? 720 : 360;
      if (track) this.tuneSource(track);
      this.applyFace();
    }
    this.announce();
  }
  sample(s: LinkSample) {
    if (!this.face) return;
    const next = this.ladder.update(s, performance.now());
    if (this.height === next) return;
    this.height = next;
    this.tuneSource(this.face);
    this.applyFace();
    this.announce();
  }
  private applyFace() {
    const sender = this.slots.get('face')?.sender;
    if (!sender) return;
    const track = this.height ? this.face : null;
    void sender.replaceTrack(track).then(async () => {
      if (!track || track !== this.face) return;
      const p = sender.getParameters();
      if (!p.encodings?.length) return;
      const h = this.height;
      const maxBitrate =
        h >= 1080 ? 2800000 : h >= 720 ? 1500000 : h >= 360 ? 420000 : 120000;
      const maxFramerate = h >= 1080 ? 30 : h >= 720 ? 24 : h >= 360 ? 15 : 8;
      Object.assign(p.encodings[0]!, {
        maxBitrate,
        maxFramerate,
        scaleResolutionDownBy: Math.max(1, (track.getSettings().height ?? h) / h),
        priority: this.profile === 'call' ? 'medium' : 'low',
        networkPriority: this.profile === 'call' ? 'medium' : 'low',
      });
      await sender.setParameters(p);
    }).catch(() => undefined);
  }
  close() {
    this.setFace(null, true);
    this.setDisplay(null);
    for (const ch of Object.values(this.channels ?? {}) as RTCDataChannel[]) ch.close();
    this.streams.clear();
  }
}
