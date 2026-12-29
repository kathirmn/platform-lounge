import type {
  CompanionDiagnostics,
  PeerConnectionState,
  RelayNotice,
  Route,
} from '@platform-lounge/rtc';
import { RelayDisclosure } from '../room/RelayStatus';

interface LinkProps {
  state: PeerConnectionState;
  diagnostics: CompanionDiagnostics | null;
  route: Route;
  relayNotice: RelayNotice | null;
  retry: () => void;
}

export function CompanionLinkBadge({ state }: Pick<LinkProps, 'state'>) {
  const live = state === 'connected';
  const failed = state === 'failed' || state === 'disconnected';
  return (
    <span
      role="status"
      className={`badge ${live ? 'badge-success' : failed ? 'badge-warning' : 'badge-neutral'}`}
      data-testid="companion-link-state"
    >
      {live ? 'Live' : failed ? 'Link failed' : 'Connecting…'}
    </span>
  );
}

export function CompanionLinkDetails({ state, diagnostics, route, relayNotice, retry }: LinkProps) {
  const down = state === 'failed' || state === 'disconnected';
  const relayed = state === 'connected' && route === 'relayed';
  const denied = relayNotice?.phase === 'denied' ? relayNotice : null;
  return (
    <>
      {relayed && <RelayDisclosure />}
      {relayNotice && !denied && (
        <p role="status" data-testid="relay-progress">
          {relayNotice.phase === 'requesting'
            ? 'No direct route yet. Asking for a relay…'
            : 'Connecting through a relay…'}
        </p>
      )}
      {(down || denied) && (
        <div className="feedback feedback-error" role="alert">
          {denied && <p data-testid="relay-denied">{denied.message}</p>}
          <p>
            {state === 'connected'
              ? 'This link may drop when its relay expires.'
              : 'Your network may be blocking the direct link, especially over 5G and Wi-Fi. Connect both devices to the same Wi-Fi and tap Retry direct.'}
          </p>
        </div>
      )}
      {(down || denied || relayed) && (
        <button type="button" className="btn btn-secondary" onClick={retry}>
          Retry direct
        </button>
      )}
      {diagnostics && (
        <p className="muted-text" data-testid="companion-diagnostics">
          Peer connection: {diagnostics.connectionState} · ICE: {diagnostics.iceConnectionState} ·
          Gathering: {diagnostics.iceGatheringState}
        </p>
      )}
    </>
  );
}
