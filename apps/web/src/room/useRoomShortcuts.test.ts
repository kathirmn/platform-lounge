import { describe, expect, it, vi } from 'vitest';
import { dispatchRoomShortcut, isEditableEventTarget, type RoomShortcutHandlers } from './useRoomShortcuts';

function makeHandlers(overrides?: Partial<RoomShortcutHandlers>) {
  const onToggleMic = vi.fn();
  const onSelectTool = vi.fn();
  const onUndo = vi.fn();
  const onStepPage = vi.fn();
  const handlers: RoomShortcutHandlers = {
    enabled: true,
    isStudyMode: true,
    isInkLocked: false,
    onToggleMic,
    onSelectTool,
    onUndo,
    onStepPage,
    ...overrides,
  };
  return { handlers, onToggleMic, onSelectTool, onUndo, onStepPage };
}

function keyEvent(
  key: string,
  extra?: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'>>
) {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: document.body,
    ...extra,
  };
}

describe('Phase 7B — Room Keyboard Shortcuts', () => {
  it('handles M, 1/2/3, Ctrl/Cmd+Z, and ArrowLeft/ArrowRight when focused outside inputs', () => {
    const { handlers, onToggleMic, onSelectTool, onUndo, onStepPage } = makeHandlers();

    expect(dispatchRoomShortcut(keyEvent('m'), handlers)).toBe(true);
    expect(dispatchRoomShortcut(keyEvent('M'), handlers)).toBe(true);
    expect(onToggleMic).toHaveBeenCalledTimes(2);

    expect(dispatchRoomShortcut(keyEvent('1'), handlers)).toBe(true);
    expect(dispatchRoomShortcut(keyEvent('2'), handlers)).toBe(true);
    expect(dispatchRoomShortcut(keyEvent('3'), handlers)).toBe(true);
    expect(onSelectTool.mock.calls).toEqual([['pointer'], ['pen'], ['highlighter']]);

    expect(dispatchRoomShortcut(keyEvent('z', { ctrlKey: true }), handlers)).toBe(true);
    expect(dispatchRoomShortcut(keyEvent('Z', { metaKey: true }), handlers)).toBe(true);
    expect(onUndo).toHaveBeenCalledTimes(2);

    expect(dispatchRoomShortcut(keyEvent('ArrowLeft'), handlers)).toBe(true);
    expect(dispatchRoomShortcut(keyEvent('ArrowRight'), handlers)).toBe(true);
    expect(onStepPage.mock.calls).toEqual([[-1], [1]]);
  });

  it('ignores all shortcuts when focus is inside input, textarea, select, or contentEditable', () => {
    const { handlers, onToggleMic, onSelectTool, onUndo, onStepPage } = makeHandlers();

    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    Object.defineProperty(editable, 'isContentEditable', { value: true });

    for (const target of [input, textarea, select, editable]) {
      expect(isEditableEventTarget(target)).toBe(true);
      expect(dispatchRoomShortcut(keyEvent('m', { target }), handlers)).toBe(false);
      expect(dispatchRoomShortcut(keyEvent('1', { target }), handlers)).toBe(false);
      expect(dispatchRoomShortcut(keyEvent('z', { ctrlKey: true, target }), handlers)).toBe(false);
      expect(dispatchRoomShortcut(keyEvent('ArrowRight', { target }), handlers)).toBe(false);
    }

    expect(onToggleMic).not.toHaveBeenCalled();
    expect(onSelectTool).not.toHaveBeenCalled();
    expect(onUndo).not.toHaveBeenCalled();
    expect(onStepPage).not.toHaveBeenCalled();
  });

  it('blocks tool and undo shortcuts during Hangout mode or when ink is locked (Blind Pin)', () => {
    const hangout = makeHandlers({ isStudyMode: false });
    expect(dispatchRoomShortcut(keyEvent('m'), hangout.handlers)).toBe(true);
    expect(dispatchRoomShortcut(keyEvent('2'), hangout.handlers)).toBe(false);
    expect(dispatchRoomShortcut(keyEvent('z', { ctrlKey: true }), hangout.handlers)).toBe(false);
    expect(dispatchRoomShortcut(keyEvent('ArrowRight'), hangout.handlers)).toBe(false);

    const locked = makeHandlers({ isInkLocked: true });
    expect(dispatchRoomShortcut(keyEvent('2'), locked.handlers)).toBe(false);
    expect(dispatchRoomShortcut(keyEvent('z', { ctrlKey: true }), locked.handlers)).toBe(false);
    expect(dispatchRoomShortcut(keyEvent('m'), locked.handlers)).toBe(true);
  });

  it('handles H Raise Hand and Space Push-to-Talk strictly when micGranted & muted outside inputs/buttons', () => {
    const onPushToTalkChange = vi.fn();
    const onToggleRaiseHand = vi.fn();
    const { handlers } = makeHandlers({
      isMuted: true,
      micGranted: true,
      onPushToTalkChange,
      onToggleRaiseHand,
    });

    expect(dispatchRoomShortcut(keyEvent('h'), handlers)).toBe(true);
    expect(onToggleRaiseHand).toHaveBeenCalledTimes(1);

    // Space hold while muted & micGranted triggers PTT.
    expect(dispatchRoomShortcut({ ...keyEvent(' '), code: 'Space', repeat: false }, handlers)).toBe(true);
    expect(onPushToTalkChange).toHaveBeenCalledWith(true);

    // Ignored when mic permission was NOT granted yet (never triggers stray getUserMedia).
    const noPerm = makeHandlers({
      isMuted: true,
      micGranted: false,
      onPushToTalkChange: vi.fn(),
    });
    expect(dispatchRoomShortcut({ ...keyEvent(' '), code: 'Space' }, noPerm.handlers)).toBe(false);

    // Ignored inside inputs and buttons.
    const input = document.createElement('input');
    const button = document.createElement('button');
    expect(dispatchRoomShortcut({ ...keyEvent(' ', { target: input }), code: 'Space' }, handlers)).toBe(false);
    expect(dispatchRoomShortcut({ ...keyEvent(' ', { target: button }), code: 'Space' }, handlers)).toBe(false);
    expect(dispatchRoomShortcut(keyEvent('h', { target: input }), handlers)).toBe(false);
  });
});
