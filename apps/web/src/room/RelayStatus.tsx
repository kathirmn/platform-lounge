import type { PeerConnectionState, RelayNotice, Route } from '@platform-lounge/rtc';

interface RelayStatusProps {
  readonly state: PeerConnectionState;
  readonly route?: Route;
  readonly notice: RelayNotice | null;
  readonly onRetryDirect: () => void;
}

export function RelayDisclosure() {
  return (
    <span className="muted-text" data-testid="relay-disclosure">
      Encrypted media is passing through a third-party relay because a direct route was blocked.
    </span>
  );
}

/** One friend's relay state: what is happening, what it means and what they can do. */
export function RelayStatus({ state, route, notice, onRetryDirect }: RelayStatusProps) {
  const connected = state === 'connected';
  const relayed = connected && route === 'relayed';
  const denied = notice?.phase === 'denied' ? notice : null;
  return (
    <>
      {relayed && <RelayDisclosure />}
      {notice && !denied && (
        <span role="status" data-testid="relay-progress">
          {notice.phase === 'requesting'
            ? 'No direct route yet. Asking for a relay…'
            : 'Connecting through a relay…'}
        </span>
      )}
      {denied && (
        <span className="feedback feedback-error" role="alert" data-testid="relay-denied">
          {denied.message}{' '}
          {connected
            ? 'This link may drop when its relay expires.'
            : 'Join the same Wi-Fi or another network, then retry.'}{' '}
          Your other friends and shared pages are not affected.
        </span>
      )}
      {(denied || relayed || state === 'failed') && (
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          onClick={onRetryDirect}
          data-testid="retry-direct-button"
        >
          Retry direct
        </button>
      )}
    </>
  );
}
