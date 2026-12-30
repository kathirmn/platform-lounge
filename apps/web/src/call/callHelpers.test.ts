import { describe, expect, it } from 'vitest';
import { FaceLadder } from '@platform-lounge/rtc';
import {
  AUTO_HIDE_CONTROLS_MS,
  CALL_VIDEO_FILTERS,
  formatCallDuration,
  getCallVideoFilterCss,
  shouldAutoHideCallControls,
  snapPipToCorner,
} from './callHelpers';

describe('Phase 8A — VideoCallWorkspace helpers & Call Mode quality ladder', () => {
  it('snaps draggable self-PiP to all 4 corners accurately', () => {
    expect(
      snapPipToCorner({ centerX: 120, centerY: 120, stageWidth: 1000, stageHeight: 800 })
    ).toBe('top-left');
    expect(
      snapPipToCorner({ centerX: 880, centerY: 120, stageWidth: 1000, stageHeight: 800 })
    ).toBe('top-right');
    expect(
      snapPipToCorner({ centerX: 120, centerY: 680, stageWidth: 1000, stageHeight: 800 })
    ).toBe('bottom-left');
    expect(
      snapPipToCorner({ centerX: 880, centerY: 680, stageWidth: 1000, stageHeight: 800 })
    ).toBe('bottom-right');
  });

  it('formats call duration in MM:SS and HH:MM:SS and resolves lightweight CSS filters', () => {
    expect(formatCallDuration(0)).toBe('00:00');
    expect(formatCallDuration(65_000)).toBe('01:05');
    expect(formatCallDuration(3_661_000)).toBe('01:01:01');

    expect(CALL_VIDEO_FILTERS.map((f) => f.id)).toEqual(['none', 'warm-studio', 'low-light']);
    expect(getCallVideoFilterCss('none')).toBe('none');
    expect(getCallVideoFilterCss('warm-studio')).toContain('sepia');
    expect(getCallVideoFilterCss('low-light')).toContain('brightness');
  });

  it('auto-hides controls only when video is active, not audio-only, and focus is outside controls', () => {
    expect(
      shouldAutoHideCallControls({
        hasActiveVideo: true,
        audioOnly: false,
        focusInsideControls: false,
        idleMs: AUTO_HIDE_CONTROLS_MS,
      })
    ).toBe(true);
    expect(
      shouldAutoHideCallControls({
        hasActiveVideo: true,
        audioOnly: false,
        focusInsideControls: true,
        idleMs: AUTO_HIDE_CONTROLS_MS + 5000,
      })
    ).toBe(false);
    expect(
      shouldAutoHideCallControls({
        hasActiveVideo: true,
        audioOnly: true,
        focusInsideControls: false,
        idleMs: AUTO_HIDE_CONTROLS_MS + 5000,
      })
    ).toBe(false);
    expect(
      shouldAutoHideCallControls({
        hasActiveVideo: false,
        audioOnly: false,
        focusInsideControls: false,
        idleMs: AUTO_HIDE_CONTROLS_MS + 5000,
      })
    ).toBe(false);
  });

  it('adapts Call Mode quality ladder: 720p baseline -> 1080p LAN Turbo -> step-down on >3% loss', () => {
    const ladder = new FaceLadder('call');
    const localHealthy = { route: 'likely-local' as const, loss: 0, rttMs: 12, limitation: 'none' as const };
    // Starts at 720p on healthy link before 15s sustain.
    expect(ladder.update(localHealthy, 0)).toBe(720);
    // Steps up to 1080p after 15s of healthy LAN Turbo samples.
    for (let t = 2000; t <= 14000; t += 2000) {
      expect(ladder.update(localHealthy, t)).toBe(720);
    }
    expect(ladder.update(localHealthy, 16000)).toBe(1080);

    // Steps down smoothly under >3% loss: 360p -> 180p -> 0 (voice protected).
    const lossy = { route: 'direct-internet' as const, loss: 0.05, rttMs: 90 };
    expect(ladder.update(lossy, 18000)).toBe(360);
    expect(ladder.update(lossy, 20000)).toBe(180);
    expect(ladder.update(lossy, 22000)).toBe(0);
  });
});
