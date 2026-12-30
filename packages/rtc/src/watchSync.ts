import type { WatchControllerMode, WatchSyncMessage } from '@platform-lounge/protocol';

export const DRIFT_HOLD_THRESHOLD_SEC = 0.25;
export const DRIFT_RELEASE_THRESHOLD_SEC = 0.12;
export const DRIFT_SEEK_THRESHOLD_SEC = 1.5;
export const DRIFT_NUDGE_FAST_RATE = 1.06;
export const DRIFT_NUDGE_SLOW_RATE = 0.94;
export const AUTO_DUCK_FACTOR = 0.55;

export interface ClockSample {
  readonly rttMs: number;
  readonly offsetMs: number;
}

/**
 * Estimates clock offset (`remoteClock - localClock`) and RTT from P2P watch-ping/pong
 * samples using a bounded sliding window and median RTT selection.
 */
export class ClockOffsetEstimator {
  private readonly samples: ClockSample[] = [];
  private readonly maxSamples: number;

  constructor(maxSamples = 7) {
    this.maxSamples = maxSamples;
  }

  public recordPong(sentAtMs: number, responderNowMs: number, receivedAtMs: number): ClockSample {
    const rttMs = Math.max(0, receivedAtMs - sentAtMs);
    // Estimate peer clock at midpoint of round trip.
    const offsetMs = responderNowMs - (sentAtMs + rttMs / 2);
    const sample: ClockSample = { rttMs, offsetMs };
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
    return sample;
  }

  public getEstimate(): { rttMs: number; offsetMs: number; sampleCount: number } {
    if (this.samples.length === 0) {
      return { rttMs: 0, offsetMs: 0, sampleCount: 0 };
    }
    const sortedByRtt = [...this.samples].sort((a, b) => a.rttMs - b.rttMs);
    // Pick the lowest-RTT half to reduce asymmetric queue jitter.
    const bestCount = Math.max(1, Math.ceil(sortedByRtt.length / 2));
    const best = sortedByRtt.slice(0, bestCount);
    const avgRtt = best.reduce((acc, s) => acc + s.rttMs, 0) / best.length;
    const avgOffset = best.reduce((acc, s) => acc + s.offsetMs, 0) / best.length;
    return {
      rttMs: Math.round(avgRtt),
      offsetMs: avgOffset,
      sampleCount: this.samples.length,
    };
  }

  public reset(): void {
    this.samples.length = 0;
  }
}

/**
 * Computes the expected media playback position at `localNowMs`, compensating for
 * estimated clock offset (`remoteClock - localClock`).
 */
export function computeTargetMediaSec(
  state: Pick<
    WatchSyncMessage,
    'playing' | 'anchorMediaSec' | 'anchorServerEpochMs' | 'playbackRate'
  >,
  localNowMs: number,
  clockOffsetMs = 0
): number {
  if (!state.playing) {
    return Math.max(0, state.anchorMediaSec);
  }
  const estimatedRemoteNowMs = localNowMs + clockOffsetMs;
  const elapsedSec = Math.max(0, (estimatedRemoteNowMs - state.anchorServerEpochMs) / 1000);
  return Math.max(0, state.anchorMediaSec + elapsedSec * state.playbackRate);
}

export type DriftAction =
  | { readonly action: 'hold'; readonly playbackRate: number; readonly status: 'synced'; readonly driftSec: number }
  | { readonly action: 'nudge'; readonly playbackRate: number; readonly status: 'catching-up'; readonly driftSec: number }
  | {
      readonly action: 'seek';
      readonly targetSec: number;
      readonly playbackRate: number;
      readonly status: 'seeking';
      readonly driftSec: number;
    };

/**
 * Smooth Rave-style drift correction:
 * - |drift| < 0.25s (or < 0.12s while already nudging): hold at baseRate (1.0x)
 * - 0.25s <= |drift| <= 1.50s: gently nudge playbackRate (1.06x behind / 0.94x ahead)
 * - |drift| > 1.50s (or forceSeek): perform one clean seek to targetMediaSec
 */
export function evaluateDriftCorrection(
  localMediaSec: number,
  targetMediaSec: number,
  currentRate: number,
  baseRate = 1.0,
  forceSeek = false
): DriftAction {
  const driftSec = targetMediaSec - localMediaSec;
  const absDrift = Math.abs(driftSec);

  if (forceSeek || absDrift > DRIFT_SEEK_THRESHOLD_SEC) {
    return {
      action: 'seek',
      targetSec: Math.max(0, targetMediaSec),
      playbackRate: baseRate,
      status: 'seeking',
      driftSec,
    };
  }

  const isCurrentlyNudging = Math.abs(currentRate - baseRate) > 0.01;
  const releaseThreshold = isCurrentlyNudging ? DRIFT_RELEASE_THRESHOLD_SEC : DRIFT_HOLD_THRESHOLD_SEC;

  if (absDrift < releaseThreshold) {
    return {
      action: 'hold',
      playbackRate: baseRate,
      status: 'synced',
      driftSec,
    };
  }

  const nudgeRate = driftSec > 0 ? baseRate * DRIFT_NUDGE_FAST_RATE : baseRate * DRIFT_NUDGE_SLOW_RATE;
  return {
    action: 'nudge',
    playbackRate: Number(nudgeRate.toFixed(3)),
    status: 'catching-up',
    driftSec,
  };
}

export function canControlWatch(controllerMode: WatchControllerMode, isHost: boolean): boolean {
  return controllerMode === 'everyone' || isHost;
}

export function shouldAcceptWatchSync(currentSeq: number, incomingSeq: number): boolean {
  return Number.isSafeInteger(incomingSeq) && incomingSeq > currentSeq;
}

/**
 * Computes the effective local media volume when Auto-Duck on Speech is enabled.
 */
export function computeDuckedVolume(
  baseVolume: number,
  anyFriendSpeaking: boolean,
  autoDuckEnabled: boolean
): number {
  const clamped = Math.max(0, Math.min(1, baseVolume));
  if (!autoDuckEnabled || !anyFriendSpeaking) {
    return clamped;
  }
  return Number((clamped * AUTO_DUCK_FACTOR).toFixed(3));
}
