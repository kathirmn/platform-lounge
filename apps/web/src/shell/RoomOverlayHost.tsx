import { X } from 'lucide-react';
import { IconButton } from '../ui/kit';
import { useEffect, useRef } from 'react';
import type { ServerKnockRequestMessage } from '@platform-lounge/protocol';
import type { ConnectionState } from '../signaling/client';

export interface RoomOverlayHostProps {
  readonly isHost: boolean;
  readonly pendingHostKnocks: readonly ServerKnockRequestMessage[];
  readonly onKnockDecision: (knockId: string, decision: 'approve' | 'deny') => void;
  readonly connectionState: ConnectionState;
  readonly isMuted: boolean;
  readonly onReconnect: () => void;
  readonly autoplayBlocked: boolean;
  readonly onUnlockAudio: () => void;
  readonly micError: string | null;
  readonly signalingError: string | null;
  readonly shortcutsOpen: boolean;
  readonly onCloseShortcuts: () => void;
}

/**
 * Single bounded overlay host for active room scenes (z-index layers 40–60).
 * Keeps knock approvals, reconnect recovery, autoplay unlock, and keyboard help
 * floating above the bounded viewport without elongating document height.
 */
export function RoomOverlayHost({
  isHost,
  pendingHostKnocks,
  onKnockDecision,
  connectionState,
  isMuted,
  onReconnect,
  autoplayBlocked,
  onUnlockAudio,
  micError,
  signalingError,
  shortcutsOpen,
  onCloseShortcuts,
}: RoomOverlayHostProps) {
  const shortcutsRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onCloseShortcuts);
  closeRef.current = onCloseShortcuts;

  // Modal behaviour: focus moves in, Tab stays in, Escape closes, focus returns.
  useEffect(() => {
    const dialog = shortcutsRef.current;
    if (!shortcutsOpen || !dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>('button, [href], input, select, textarea'));
    focusable()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = (at + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      items[next]?.focus();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      opener?.focus?.();
    };
  }, [shortcutsOpen]);

  return (
    <div className="room-overlay-host" data-testid="room-overlay-host">
      {isHost && pendingHostKnocks.length > 0 && (
        <div
          className="knock-host-stack"
          role="region"
          aria-label="Pending join requests"
          data-testid="host-knock-banner"
        >
          {pendingHostKnocks.slice(0, 3).map((req) => (
            <div
              key={req.knockId}
              className="knock-host-row"
              data-testid={`knock-request-${req.knockId}`}
            >
              <span>
                <strong>{req.displayName}</strong> wants to join
              </span>
              <div className="action-row" style={{ margin: 0 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  onClick={() => onKnockDecision(req.knockId, 'approve')}
                  data-testid="knock-approve-button"
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => onKnockDecision(req.knockId, 'deny')}
                  data-testid="knock-deny-button"
                >
                  Deny
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {connectionState !== 'connected' && connectionState !== 'connecting' && (
        <div className="overlay-toast" role="status" data-testid="connection-recovery">
          <span>
            Connection dropped. Pages and ink stay in this tab; mic stays{' '}
            {isMuted ? 'muted' : 'as set'}.
          </span>
          {connectionState === 'disconnected' && (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={onReconnect}
              data-testid="reconnect-button"
            >
              Reconnect
            </button>
          )}
        </div>
      )}

      {autoplayBlocked && (
        <div className="overlay-toast" role="status">
          <span>Your browser paused the sound.</span>
          <button
            type="button"
            className="btn btn-primary btn-compact"
            onClick={onUnlockAudio}
            data-testid="unlock-audio-button"
          >
            Turn on sound
          </button>
        </div>
      )}

      {micError && (
        <div className="overlay-toast overlay-toast-error" role="alert" data-testid="mic-permission-error">
          <span>{micError}</span>
        </div>
      )}

      {signalingError && (
        <div className="overlay-toast overlay-toast-error" role="alert" data-testid="signaling-error">
          <span>{signalingError}</span>
        </div>
      )}

      {shortcutsOpen && (
        <div
          className="studio-modal-scrim"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shortcuts-dialog-heading"
          data-testid="keyboard-shortcuts-dialog"
          ref={shortcutsRef}
        >
          <div className="studio-modal-body shortcuts">
            <div className="panel-header">
              <h2 id="shortcuts-dialog-heading" className="section-title">
                Keyboard shortcuts
              </h2>
              <IconButton icon={X} size="sm" label="Close shortcuts" onClick={onCloseShortcuts} />
            </div>
            <ul className="shortcut-list" data-testid="keyboard-shortcuts-help">
              <li>
                <span>Mute or unmute</span>
                <span className="keys"><kbd>M</kbd></span>
              </li>
              <li>
                <span>Hold to talk while muted</span>
                <span className="keys"><kbd>Space</kbd></span>
              </li>
              <li>
                <span>Raise or lower your hand</span>
                <span className="keys"><kbd>H</kbd></span>
              </li>
              <li>
                <span>Pointer, pen, highlighter</span>
                <span className="keys"><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd></span>
              </li>
              <li>
                <span>Undo</span>
                <span className="keys"><kbd>Ctrl</kbd><kbd>Z</kbd></span>
              </li>
              <li>
                <span>Previous or next page</span>
                <span className="keys"><kbd>←</kbd><kbd>→</kbd></span>
              </li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
