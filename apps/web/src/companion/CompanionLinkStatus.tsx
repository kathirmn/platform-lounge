import type { CompanionDiagnostics, PeerConnectionState } from '@platform-lounge/rtc';

interface LinkProps {
  state: PeerConnectionState;
  diagnostics: CompanionDiagnostics | null;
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

export function CompanionLinkDetails({ state, diagnostics, retry }: LinkProps) {
  return (
    <>
      {(state === 'failed' || state === 'disconnected') && (
        <div className="feedback feedback-error" role="alert">
          <p>
            Your network may be blocking the direct link, especially over 5G and Wi-Fi.
            Connect both devices to the same Wi-Fi and tap Retry link.
            TURN fallback is planned for Phase 5.
          </p>
          <button type="button" className="btn btn-secondary" onClick={retry}>
            Retry link
          </button>
        </div>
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
