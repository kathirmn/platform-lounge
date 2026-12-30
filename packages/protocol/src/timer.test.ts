import { describe, expect, it } from 'vitest';
import {
  STUDY_TIMER_PRESETS,
  computeTimerRemainingMs,
  createIdleTimerState,
  formatTimerDisplay,
  parseStudyControlMessage,
  pauseTimerState,
  resetTimerState,
  shouldAcceptTimerState,
  startTimerState,
} from './timer.js';

describe('Phase 7C — Synced Study Timer & Raise Hand protocol', () => {
  it('supports 25m, 50m, and 5m presets with drift-free anchorEpochMs math', () => {
    expect(STUDY_TIMER_PRESETS.map((p) => p.durationMs)).toEqual([
      25 * 60_000,
      50 * 60_000,
      5 * 60_000,
    ]);

    const idle = createIdleTimerState(STUDY_TIMER_PRESETS[0]!.durationMs, STUDY_TIMER_PRESETS[0]!.label);
    expect(formatTimerDisplay(computeTimerRemainingMs(idle, 100_000))).toBe('25:00');

    const running = startTimerState(idle, 1_000_000);
    expect(running.status).toBe('running');
    expect(running.seq).toBe(1);
    expect(computeTimerRemainingMs(running, 1_000_000 + 65_000)).toBe(25 * 60_000 - 65_000);
    expect(formatTimerDisplay(computeTimerRemainingMs(running, 1_000_000 + 65_000))).toBe('23:55');

    const paused = pauseTimerState(running, 1_000_000 + 65_000);
    expect(paused.status).toBe('paused');
    expect(paused.seq).toBe(2);
    // Remaining time freezes while paused even as wall clock advances.
    expect(computeTimerRemainingMs(paused, 1_000_000 + 999_000)).toBe(25 * 60_000 - 65_000);

    const resumed = startTimerState(paused, 2_000_000);
    expect(resumed.status).toBe('running');
    expect(resumed.seq).toBe(3);
    expect(computeTimerRemainingMs(resumed, 2_000_000 + 5_000)).toBe(25 * 60_000 - 70_000);

    const reset = resetTimerState(resumed, {
      durationMs: STUDY_TIMER_PRESETS[2]!.durationMs,
      phaseLabel: STUDY_TIMER_PRESETS[2]!.label,
    });
    expect(reset.status).toBe('idle');
    expect(reset.remainingMs).toBe(5 * 60_000);
    expect(reset.seq).toBe(4);
  });

  it('rejects stale seq updates and validates P2P control frames', () => {
    const t1 = startTimerState(createIdleTimerState(), 10_000); // seq 1
    const t2 = pauseTimerState(t1, 15_000); // seq 2
    expect(shouldAcceptTimerState(t1, t2)).toBe(true);
    expect(shouldAcceptTimerState(t2, t1)).toBe(false);
    expect(shouldAcceptTimerState(t2, t2)).toBe(false);

    const parsedTimer = parseStudyControlMessage(
      JSON.stringify({ v: 1, type: 'study-timer', state: t2 })
    );
    expect(parsedTimer?.type).toBe('study-timer');

    const parsedHand = parseStudyControlMessage(
      JSON.stringify({ v: 1, type: 'raise-hand', raised: true, seq: 1 })
    );
    expect(parsedHand).toEqual({ v: 1, type: 'raise-hand', raised: true, seq: 1 });

    expect(parseStudyControlMessage(JSON.stringify({ v: 2, type: 'raise-hand', raised: true, seq: 1 }))).toBeNull();
    expect(parseStudyControlMessage('not-json')).toBeNull();
  });
});
