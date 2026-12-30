import { liveDeskConstraints } from './liveDesk.js';
import type { Route } from './routeClassifier.js';

export interface LinkSample {
  route: Route;
  rttMs?: number;
  loss?: number;
  limitation?: string;
  freeze?: boolean;
}

export type PreviewHeight = 360 | 720 | 1080;

export class PreviewLadder {
  private healthySince?: number;
  private lastSample?: number;
  private height: PreviewHeight = 720;

  update(sample: LinkSample, now: number): PreviewHeight {
    const pressure = (sample.loss ?? 0) > 0.03 || sample.freeze ||
      sample.limitation === 'cpu' || sample.limitation === 'bandwidth';
    const healthy = sample.route === 'likely-local' && (sample.loss ?? 1) < 0.01 &&
      (sample.rttMs ?? Infinity) < 30 && (!sample.limitation || sample.limitation === 'none');
    if (this.lastSample !== undefined && now - this.lastSample > 3500) this.healthySince = undefined;
    this.lastSample = now;
    if (pressure || !healthy) {
      this.healthySince = undefined;
      if (pressure) this.height = this.height === 1080 ? 720 : 360;
      else if (this.height === 1080) this.height = 720;
    } else {
      this.healthySince ??= now;
      if (now - this.healthySince >= 15000) {
        this.height = this.height === 360 ? 720 : 1080;
        this.healthySince = now;
      }
    }
    return this.height;
  }
}

export function previewConstraints(height: PreviewHeight): MediaTrackConstraints {
  const fps = height === 1080 ? 20 : height === 720 ? 12 : 10;
  return {
    width: { ideal: height * 16 / 9, max: height * 16 / 9 },
    height: { ideal: height, max: height },
    frameRate: { ideal: fps, max: fps },
  };
}

// Only the private video track is eligible. Never touch audio senders or page data.
export function adaptPreview(track: MediaStreamTrack, faces: readonly MediaStreamTrack[] = []) {
  const ladder = new PreviewLadder();
  let applied: PreviewHeight | undefined;
  let target: PreviewHeight = 720;
  let busy = false;
  let live = false;

  async function apply() {
    if (busy || target === applied || !track.enabled || track.readyState === 'ended') return;
    busy = true;
    const next = target;
    const wasLive = live;
    const limits = live ? liveDeskConstraints(next) : previewConstraints(next);
    try {
      await track.applyConstraints({ ...track.getConstraints(), ...limits });
      applied = next;
    } catch {
      // Some cameras only support fixed capture sizes. Keep the existing stream.
    } finally {
      busy = false;
      if (wasLive !== live) applied = undefined;
      if (target !== next || wasLive !== live) void apply();
    }
  }

  const adapt = (sample: LinkSample) => {
    const next = ladder.update(sample, performance.now());
    if (next < target) {
      for (const face of faces) if (face.kind === 'video') face.enabled = false;
    }
    target = next;
    void apply();
  };
  /** Live desk keeps detail at 5-10 fps instead of the smoother private preview. */
  const setLive = (next: boolean) => {
    if (next === live) return;
    live = next;
    applied = undefined;
    void apply();
  };
  return Object.assign(adapt, { setLive });
}
