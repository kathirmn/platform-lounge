import { useEffect, useRef } from 'react';
import type { InkTool } from '@platform-lounge/ink';

export interface RoomShortcutHandlers {
  readonly enabled: boolean;
  readonly isStudyMode: boolean;
  readonly isInkLocked: boolean;
  readonly isMuted?: boolean;
  readonly micGranted?: boolean;
  readonly onToggleMic: () => void;
  readonly onPushToTalkChange?: (active: boolean) => void;
  readonly onToggleRaiseHand?: () => void;
  readonly onSelectTool?: (tool: InkTool) => void;
  readonly onUndo?: () => void;
  readonly onStepPage?: (delta: -1 | 1) => void;
}

/**
 * Returns true if the event target is a text input, textarea, select, or contentEditable
 * so keyboard shortcuts never hijack typing.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as HTMLElement;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (typeof el.closest === 'function') {
    return Boolean(
      el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
    );
  }
  return false;
}

function isInteractiveButtonTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'A') return true;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('button, a, [role="button"]'));
  }
  return false;
}

/**
 * Pure dispatcher for room keyboard shortcuts (unit-testable without DOM wiring).
 * Returns true if the shortcut was handled.
 */
export function dispatchRoomShortcut(
  event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'> & {
    readonly code?: string;
    readonly repeat?: boolean;
  },
  handlers: RoomShortcutHandlers
): boolean {
  if (!handlers.enabled || isEditableEventTarget(event.target)) {
    return false;
  }

  const key = event.key;
  const lower = key.toLowerCase();

  // Ctrl+Z / Cmd+Z -> Undo latest stroke in Study Mode (when ink is not locked).
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && lower === 'z') {
    if (handlers.isStudyMode && !handlers.isInkLocked && handlers.onUndo) {
      handlers.onUndo();
      return true;
    }
    return false;
  }

  // Ignore other modified keys so browser shortcuts stay intact.
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }

  // Push-to-Talk: Space hold while muted ONLY when mic permission was already granted.
  if (key === ' ' || event.code === 'Space') {
    if (
      handlers.micGranted &&
      handlers.isMuted &&
      handlers.onPushToTalkChange &&
      !isInteractiveButtonTarget(event.target)
    ) {
      if (!event.repeat) {
        handlers.onPushToTalkChange(true);
      }
      return true;
    }
    return false;
  }

  if (lower === 'm') {
    handlers.onToggleMic();
    return true;
  }

  if (lower === 'h' && handlers.onToggleRaiseHand) {
    handlers.onToggleRaiseHand();
    return true;
  }

  if (!handlers.isStudyMode) {
    return false;
  }

  if (!handlers.isInkLocked && handlers.onSelectTool) {
    if (key === '1') {
      handlers.onSelectTool('pointer');
      return true;
    }
    if (key === '2') {
      handlers.onSelectTool('pen');
      return true;
    }
    if (key === '3') {
      handlers.onSelectTool('highlighter');
      return true;
    }
  }

  if (handlers.onStepPage) {
    if (key === 'ArrowLeft') {
      handlers.onStepPage(-1);
      return true;
    }
    if (key === 'ArrowRight') {
      handlers.onStepPage(1);
      return true;
    }
  }

  return false;
}

export function useRoomShortcuts(handlers: RoomShortcutHandlers): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const { enabled } = handlers;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const handled = dispatchRoomShortcut(event, handlersRef.current);
      if (handled) {
        event.preventDefault();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === ' ' || event.code === 'Space') {
        handlersRef.current.onPushToTalkChange?.(false);
      }
    };
    const onBlur = () => {
      handlersRef.current.onPushToTalkChange?.(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      handlersRef.current.onPushToTalkChange?.(false);
    };
  }, [enabled]);
}
