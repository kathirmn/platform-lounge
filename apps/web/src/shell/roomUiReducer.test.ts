import { describe, expect, it } from 'vitest';
import { INITIAL_ROOM_UI_STATE, roomUiReducer } from './roomUiReducer';

describe('roomUiReducer', () => {
  it('blocks selecting screen stage when no screen share is active and restores deck when share ends', () => {
    const blocked = roomUiReducer(INITIAL_ROOM_UI_STATE, {
      type: 'select-study-stage',
      stage: 'screen',
      screenAvailable: false,
    });
    expect(blocked.studyStage).toBe('deck');

    const active = roomUiReducer(blocked, { type: 'screen-share-changed', active: true });
    expect(active.studyStage).toBe('screen');

    const restored = roomUiReducer(active, { type: 'screen-share-changed', active: false });
    expect(restored.studyStage).toBe('deck');
  });

  it('switches to live-desk when active and restores deck when live-desk stops', () => {
    const live = roomUiReducer(INITIAL_ROOM_UI_STATE, { type: 'live-desk-changed', active: true });
    expect(live.studyStage).toBe('live-desk');

    const back = roomUiReducer(live, { type: 'live-desk-changed', active: false });
    expect(back.studyStage).toBe('deck');
  });

  it('maintains exclusive inspector tab selection and cleanly closes overlays on mode change', () => {
    const phone = roomUiReducer(INITIAL_ROOM_UI_STATE, {
      type: 'select-study-inspector',
      tab: 'phone',
    });
    expect(phone.studyInspector).toBe('phone');

    const closed = roomUiReducer(phone, { type: 'toggle-study-inspector' });
    expect(closed.studyInspector).toBeNull();

    const withTimer = roomUiReducer(
      roomUiReducer(closed, { type: 'toggle-timer-popover', open: true }),
      { type: 'set-overlay', overlay: 'shortcuts' }
    );
    expect(withTimer.timerPopoverOpen).toBe(true);
    expect(withTimer.overlay).toBe('shortcuts');

    const inHangout = roomUiReducer(withTimer, { type: 'mode-changed', mode: 'hangout' });
    expect(inHangout.timerPopoverOpen).toBe(false);
    expect(inHangout.overlay).toBe('none');
  });

  it('opens hangout drawer automatically when selecting a hangout tab', () => {
    const closed = roomUiReducer(INITIAL_ROOM_UI_STATE, {
      type: 'toggle-hangout-drawer',
      open: false,
    });
    expect(closed.hangoutDrawerOpen).toBe(false);

    const queue = roomUiReducer(closed, { type: 'select-hangout-tab', tab: 'queue' });
    expect(queue.hangoutDrawerOpen).toBe(true);
    expect(queue.hangoutTab).toBe('queue');
  });
});
