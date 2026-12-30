import { describe, expect, it } from 'vitest';
import {
  ClockOffsetEstimator,
  DRIFT_NUDGE_FAST_RATE,
  DRIFT_NUDGE_SLOW_RATE,
  canControlWatch,
  computeDuckedVolume,
  computeTargetMediaSec,
  evaluateDriftCorrection,
  shouldAcceptWatchSync,
} from './watchSync.js';

describe('Rave-style Watch Sync engine', () => {
  it('estimates clock offset and RTT accurately from watch-pong samples', () => {
    const estimator = new ClockOffsetEstimator();
    // Local sent at 1000, received at 1080 (RTT 80ms, midpoint 1040).
    // Remote clock was 1240 at midpoint => offset = +200ms.
    estimator.recordPong(1000, 1240, 1080);
    estimator.recordPong(2000, 2240, 2060); // RTT 60ms, midpoint 2030 => offset +210ms
    const est = estimator.getEstimate();
    expect(est.sampleCount).toBe(2);
    expect(est.rttMs).toBe(60);
    expect(est.offsetMs).toBe(210);
  });

  it('computes compensated target playback position when playing and paused', () => {
    const playingState = {
      playing: true,
      anchorMediaSec: 10,
      anchorServerEpochMs: 100_000,
      playbackRate: 1,
    };
    // Local clock is 105_000 with +500ms offset => remote is 105_500 => elapsed 5.5s => 15.5s
    expect(computeTargetMediaSec(playingState, 105_000, 500)).toBeCloseTo(15.5, 3);

    const pausedState = { ...playingState, playing: false };
    expect(computeTargetMediaSec(pausedState, 120_000, 500)).toBe(10);
  });

  it('holds 1.0x under 0.25s drift, nudges 1.06x/0.94x between 0.25s-1.5s, and seeks above 1.5s', () => {
    // < 0.25s => hold 1.0x
    const hold = evaluateDriftCorrection(20.0, 20.18, 1.0);
    expect(hold.action).toBe('hold');
    expect(hold.playbackRate).toBe(1.0);
    expect(hold.status).toBe('synced');

    // Behind by 0.6s => nudge 1.06x
    const behind = evaluateDriftCorrection(20.0, 20.6, 1.0);
    expect(behind.action).toBe('nudge');
    expect(behind.playbackRate).toBe(DRIFT_NUDGE_FAST_RATE);
    expect(behind.status).toBe('catching-up');

    // Ahead by 0.6s => nudge 0.94x
    const ahead = evaluateDriftCorrection(20.6, 20.0, 1.0);
    expect(ahead.action).toBe('nudge');
    expect(ahead.playbackRate).toBe(DRIFT_NUDGE_SLOW_RATE);
    expect(ahead.status).toBe('catching-up');

    // Hysteresis: while nudging, stays nudging at 0.18s drift, releases below 0.12s
    const stillNudging = evaluateDriftCorrection(20.0, 20.18, DRIFT_NUDGE_FAST_RATE);
    expect(stillNudging.action).toBe('nudge');
    const released = evaluateDriftCorrection(20.0, 20.09, DRIFT_NUDGE_FAST_RATE);
    expect(released.action).toBe('hold');
    expect(released.playbackRate).toBe(1.0);

    // > 1.5s => clean seek
    const seek = evaluateDriftCorrection(20.0, 24.5, 1.0);
    expect(seek.action).toBe('seek');
    if (seek.action === 'seek') {
      expect(seek.targetSec).toBe(24.5);
    }
    expect(seek.playbackRate).toBe(1.0);
  });

  it('enforces monotonic seq and host-only vs everyone controller permissions', () => {
    expect(shouldAcceptWatchSync(5, 6)).toBe(true);
    expect(shouldAcceptWatchSync(5, 5)).toBe(false);
    expect(shouldAcceptWatchSync(5, 4)).toBe(false);

    expect(canControlWatch('host-only', true)).toBe(true);
    expect(canControlWatch('host-only', false)).toBe(false);
    expect(canControlWatch('everyone', false)).toBe(true);
  });

  it('computes auto-ducked volume when friends speak', () => {
    expect(computeDuckedVolume(0.8, true, true)).toBeCloseTo(0.44, 3);
    expect(computeDuckedVolume(0.8, false, true)).toBe(0.8);
    expect(computeDuckedVolume(0.8, true, false)).toBe(0.8);
  });
});
