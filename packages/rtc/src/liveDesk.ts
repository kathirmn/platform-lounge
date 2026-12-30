import type { LinkSample } from './lanTurbo.js';

export interface LiveDeskQuality {
  readonly height: 360 | 720 | 1080;
  readonly fps: number;
  readonly bitrate: number;
}

/** Lowest to highest. Detail beats motion, so frame rate stays between 5 and 10. */
export const LIVE_DESK_LEVELS: readonly LiveDeskQuality[] = [
  { height: 360, fps: 5, bitrate: 200_000 },
  { height: 720, fps: 5, bitrate: 500_000 },
  { height: 720, fps: 10, bitrate: 1_200_000 },
  { height: 1080, fps: 10, bitrate: 2_500_000 },
];

const START_LEVEL = 2;
const HEALTHY_SAMPLES = 5;
const STRIKE_LIMIT = 4;

export function liveDeskConstraints(height: 360 | 720 | 1080): MediaTrackConstraints {
  const fps = height === 360 ? 5 : 10;
  return {
    width: { ideal: (height * 16) / 9, max: (height * 16) / 9 },
    height: { ideal: height, max: height },
    frameRate: { ideal: fps, max: 10 },
  };
}

/**
 * Picks the video quality for one classmate from two-second link samples.
 * Loss above 3% or CPU pressure steps down after two bad samples in a row, a weak upload after
 * four, because a new encoder always starts below its target. Below the lowest level it pauses.
 */
export class LiveDeskLadder {
  private level = START_LEVEL;
  private strikes = 0;
  private healthy = 0;
  private paused = false;

  public current(): LiveDeskQuality | null {
    return this.paused ? null : LIVE_DESK_LEVELS[this.level]!;
  }

  public update(sample: LinkSample): LiveDeskQuality | null {
    if (this.paused) return null;
    // Relays are metered and 1080p is only for confirmed local paths.
    const cap = sample.route === 'likely-local' ? 3 : sample.route === 'relayed' ? 1 : 2;
    this.level = Math.min(this.level, cap);

    const severe = (sample.loss ?? 0) > 0.03 || sample.limitation === 'cpu';
    if (severe || sample.limitation === 'bandwidth') {
      this.healthy = 0;
      this.strikes += severe ? 2 : 1;
      if (this.strikes >= STRIKE_LIMIT) {
        this.strikes = 0;
        if (this.level === 0) this.paused = true;
        else this.level -= 1;
      }
    } else if (sample.loss !== undefined && sample.loss < 0.01) {
      this.strikes = 0;
      this.healthy += 1;
      if (this.healthy >= HEALTHY_SAMPLES && this.level < cap) {
        this.level += 1;
        this.healthy = 0;
      }
    }
    return this.current();
  }
}

export interface LiveDeskLink {
  setLiveDeskTrack(track: MediaStreamTrack | null): Promise<void>;
  setLiveDeskQuality(quality: LiveDeskQuality): Promise<void>;
}

export interface LiveDeskStatus {
  readonly pausedPeerIds: readonly string[];
  readonly allPaused: boolean;
  /** Highest resolution any classmate can use, so the camera captures no more than needed. */
  readonly captureHeight: 360 | 720 | 1080;
}

/**
 * Forwards one camera track to each classmate and adapts every link on its own.
 * It owns the track it is given: stopping the live desk also ends that track.
 */
export class LiveDeskBroadcaster {
  private track: MediaStreamTrack | null = null;
  private readonly links = new Map<string, { link: LiveDeskLink; ladder: LiveDeskLadder }>();

  constructor(private readonly onStatus: (status: LiveDeskStatus) => void) {}

  public isLive(): boolean {
    return this.track !== null;
  }

  public start(track: MediaStreamTrack): void {
    if (track.kind !== 'video') throw new Error('Live desk accepts only a video track.');
    this.stop();
    if ('contentHint' in track) track.contentHint = 'detail';
    this.track = track;
  }

  public addLink(peerId: string, link: LiveDeskLink): void {
    if (!this.track || this.links.has(peerId)) return;
    const ladder = new LiveDeskLadder();
    this.links.set(peerId, { link, ladder });
    void link.setLiveDeskTrack(this.track);
    void link.setLiveDeskQuality(ladder.current()!);
  }

  public removeLink(peerId: string): void {
    this.links.delete(peerId);
  }

  public sample(peerId: string, sample: LinkSample): void {
    const entry = this.links.get(peerId);
    if (!entry) return;
    const before = entry.ladder.current();
    const next = entry.ladder.update(sample);
    if (next === before) return;
    // Only this classmate's video changes. Their voice and everyone else's link are untouched.
    if (next) void entry.link.setLiveDeskQuality(next);
    else void entry.link.setLiveDeskTrack(null);
    this.onStatus(this.status());
  }

  public status(): LiveDeskStatus {
    const levels = [...this.links].map(([id, { ladder }]) => [id, ladder.current()] as const);
    const heights = levels.map(([, quality]) => quality?.height ?? 360);
    const pausedPeerIds = levels.filter(([, quality]) => !quality).map(([id]) => id);
    return {
      pausedPeerIds,
      allPaused: levels.length > 0 && pausedPeerIds.length === levels.length,
      captureHeight: heights.includes(1080) ? 1080 : heights.includes(720) || !heights.length ? 720 : 360,
    };
  }

  /**
   * Ends the track first, because `replaceTrack(null)` can wait behind a negotiation in progress.
   * No frame leaves this device from this call on.
   */
  public stop(): void {
    this.track?.stop();
    this.track = null;
    for (const { link } of this.links.values()) void link.setLiveDeskTrack(null);
    this.links.clear();
  }
}
