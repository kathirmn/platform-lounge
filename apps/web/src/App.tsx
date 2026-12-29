import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createSyntheticInviteUrl,
  parseInviteUrl,
  type InviteErrorReason,
  type ParsedInvite,
} from '@platform-lounge/protocol';
import { InAppBrowserBanner } from './components/InAppBrowserBanner';
import { detectInAppBrowser } from './lib/inAppBrowser';

interface AppProps {
  /** Optional User-Agent override for deterministic unit testing. */
  readonly userAgentOverride?: string;
}

type CopyStatus = 'idle' | 'copied' | 'denied';

function getRouteLocation() {
  return {
    href: window.location.href,
    origin: window.location.origin,
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  };
}

function getInviteErrorCopy(reason: InviteErrorReason): { title: string; detail: string } {
  switch (reason) {
    case 'secret_in_query':
      return {
        title: 'Invite link placed a secret in the query string',
        detail:
          'For your privacy, invite secrets are only allowed after the # fragment so browsers never send them to servers or logs. Ask the host for a valid link.',
      };
    case 'secret_in_path':
      return {
        title: 'Invite link has an unexpected path format',
        detail:
          'Invite links must use /room/<CODE>#<secret> with the secret strictly in the # fragment.',
      };
    case 'missing_fragment':
      return {
        title: 'Invite link is missing its room secret',
        detail:
          'The room code alone cannot authorize a join. Ask the host to copy the full invite link including the # fragment.',
      };
    case 'invalid_fragment':
      return {
        title: 'Invite secret format is invalid',
        detail:
          'This preview link appears truncated or malformed. Ask the host to share the link again.',
      };
    case 'invalid_room_code':
    default:
      return {
        title: 'Room code is not valid',
        detail:
          'Check that the invite link was copied completely, or return to the start screen.',
      };
  }
}

export function App({ userAgentOverride }: AppProps) {
  const [locationState, setLocationState] = useState(getRouteLocation);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [showPermissionHelp, setShowPermissionHelp] = useState(false);

  const syncLocation = useCallback(() => {
    setLocationState(getRouteLocation());
    setCopyStatus('idle');
  }, []);

  useEffect(() => {
    window.addEventListener('popstate', syncLocation);
    window.addEventListener('hashchange', syncLocation);
    return () => {
      window.removeEventListener('popstate', syncLocation);
      window.removeEventListener('hashchange', syncLocation);
    };
  }, [syncLocation]);

  const userAgent = userAgentOverride ?? navigator.userAgent;
  const inAppDetection = useMemo(() => detectInAppBrowser(userAgent), [userAgent]);

  const isRoomPath = locationState.pathname.startsWith('/room');
  const parsedInvite: ParsedInvite | null = useMemo(() => {
    if (!isRoomPath) {
      return null;
    }
    return parseInviteUrl(locationState.href, locationState.origin);
  }, [isRoomPath, locationState.href, locationState.origin]);

  const navigateTo = useCallback(
    (nextUrl: string) => {
      window.history.pushState(null, '', nextUrl);
      syncLocation();
    },
    [syncLocation]
  );

  const handleOpenSyntheticPreview = useCallback(() => {
    const previewUrl = createSyntheticInviteUrl(locationState.origin);
    navigateTo(previewUrl);
  }, [locationState.origin, navigateTo]);

  const handleBackToLanding = useCallback(() => {
    navigateTo('/');
  }, [navigateTo]);

  const handleCopyInvite = useCallback(async () => {
    // Keep the exact current URL (including #fragment) without logging it.
    const urlToCopy = window.location.href;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        setCopyStatus('denied');
        setShowPermissionHelp(true);
        return;
      }
      await navigator.clipboard.writeText(urlToCopy);
      setCopyStatus('copied');
    } catch {
      // Clipboard permission may be denied in embedded browsers or strict contexts.
      setCopyStatus('denied');
      setShowPermissionHelp(true);
    }
  }, []);

  return (
    <div className="page-shell">
      <header className="top-bar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <span className="brand-name">Platform Lounge</span>
          <span className="phase-pill">Phase 0 Preview</span>
        </div>
      </header>

      <main className="main-content">
        {!bannerDismissed && inAppDetection.isInApp && (
          <InAppBrowserBanner
            detection={inAppDetection}
            copyLabel={isRoomPath ? 'Copy invite' : 'Copy page link'}
            copyStatus={copyStatus}
            onCopyInvite={() => {
              void handleCopyInvite();
            }}
            onContinueAnyway={() => setBannerDismissed(true)}
          />
        )}

        {!isRoomPath ? (
          <section className="card" aria-labelledby="landing-heading" data-testid="landing-view">
            <p className="eyebrow">Study Mode · 2–4 students</p>
            <h1 id="landing-heading" className="hero-title">
              Open a study room from a shared link
            </h1>
            <p className="lead-text">
              Platform Lounge keeps study sessions lightweight and private. Camera and microphone
              stay off at entry, and nothing is requested on page load.
            </p>

            <div className="status-callout" role="status">
              <strong>Phase 0 entry preview:</strong> Live room creation and WebSocket signaling
              connect in Phase 1. Room creation and joining stay disabled until signaling is
              verified.
            </div>

            <div className="action-stack">
              <button
                type="button"
                className="btn btn-primary btn-disabled"
                disabled
                aria-disabled="true"
                data-testid="start-room-disabled"
              >
                Start study room (available in Phase 1)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleOpenSyntheticPreview}
                data-testid="preview-invite-action"
              >
                Preview guest invite link
              </button>
            </div>

            <div className="privacy-grid" aria-label="Privacy defaults">
              <div className="privacy-item">
                <h2>No startup permissions</h2>
                <p>Opening a link never prompts for your microphone or camera.</p>
              </div>
              <div className="privacy-item">
                <h2>Fragment-only secrets</h2>
                <p>Invite tokens stay in the URL #fragment and are never sent to servers.</p>
              </div>
              <div className="privacy-item">
                <h2>No server storage</h2>
                <p>Calls and shared study pages are never stored or recorded in the cloud.</p>
              </div>
            </div>
          </section>
        ) : parsedInvite?.ok ? (
          <section
            className="card"
            aria-labelledby="invite-heading"
            data-testid="invite-preview-view"
          >
            <div className="room-header">
              <div>
                <p className="eyebrow">Guest invite preview</p>
                <h1 id="invite-heading" className="hero-title">
                  Room <span className="room-code" data-testid="room-code">{parsedInvite.roomCode}</span>
                </h1>
              </div>
              <span className="badge badge-neutral">Invite link ready</span>
            </div>

            <p className="lead-text">
              Your invite secret stays in your browser&apos;s URL fragment and is preserved if you
              reload or open this link in Chrome or Safari.
            </p>

            <section className="privacy-box" aria-labelledby="privacy-notice-heading">
              <h2 id="privacy-notice-heading" className="section-title">
                Before you join — privacy notice
              </h2>
              <ul className="privacy-list">
                <li>
                  <strong>Direct connection visibility:</strong> Study calls connect directly
                  between devices when possible, which exposes your network IP address to other
                  participants (or a relay server when direct routes are unavailable).
                </li>
                <li>
                  <strong>No server storage:</strong> Voice calls, live pointers, and shared study
                  pages are never stored or recorded on our servers.
                </li>
                <li>
                  <strong>Local downloads persist:</strong> Any notes or PDFs you choose to save
                  remain on your device until you delete them.
                </li>
                <li>
                  <strong>Muted by default:</strong> Microphone and camera stay off on entry and
                  are never requested on page load.
                </li>
              </ul>
            </section>

            <div className="action-stack">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void handleCopyInvite();
                }}
                data-testid="copy-invite-button"
              >
                {copyStatus === 'copied' ? 'Invite copied' : 'Copy invite'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-disabled"
                disabled
                aria-disabled="true"
                data-testid="join-room-disabled"
              >
                Join room (signaling arrives in Phase 1)
              </button>
            </div>

            {copyStatus === 'copied' && (
              <p className="feedback feedback-success" role="status" data-testid="copy-feedback">
                Full invite link copied (including the secret fragment). Paste it into Chrome or
                Safari if needed.
              </p>
            )}

            {copyStatus === 'denied' && (
              <div className="feedback feedback-error" role="alert" data-testid="permission-error">
                <strong>Clipboard access was blocked by this browser.</strong> You can still copy
                the full invite URL directly from your browser&apos;s address bar, or open this page
                in Chrome or Safari.
              </div>
            )}

            <div className="card-footer">
              <button type="button" className="link-button" onClick={handleBackToLanding}>
                Back to start screen
              </button>
            </div>
          </section>
        ) : (
          <section
            className="card"
            aria-labelledby="invalid-invite-heading"
            data-testid="invalid-invite-view"
          >
            <p className="eyebrow">Invite check</p>
            <h1 id="invalid-invite-heading" className="hero-title">
              {getInviteErrorCopy(parsedInvite?.reason ?? 'invalid_room_code').title}
            </h1>
            <p className="lead-text">
              {getInviteErrorCopy(parsedInvite?.reason ?? 'invalid_room_code').detail}
            </p>
            <div className="action-stack">
              <button type="button" className="btn btn-primary" onClick={handleBackToLanding}>
                Return to start screen
              </button>
            </div>
          </section>
        )}

        <section className="help-card" aria-labelledby="permission-help-heading">
          <div className="help-header">
            <h2 id="permission-help-heading" className="section-title">
              Browser &amp; permission help
            </h2>
            <button
              type="button"
              className="link-button"
              aria-expanded={showPermissionHelp}
              onClick={() => setShowPermissionHelp((prev) => !prev)}
              data-testid="toggle-permission-help"
            >
              {showPermissionHelp ? 'Hide details' : 'Having trouble?'}
            </button>
          </div>
          {showPermissionHelp ? (
            <div className="help-body" data-testid="permission-help-content">
              <p>
                Even if no in-app browser banner appeared, some messaging apps restrict clipboard,
                microphone, or camera permissions.
              </p>
              <ul>
                <li>Copy the invite URL from the address bar and open it in Chrome or Safari.</li>
                <li>
                  If a permission prompt is later denied, tap the lock or site-settings icon next to
                  the address bar to allow access when you are ready to join.
                </li>
                <li>
                  Platform Lounge never asks for microphone or camera access automatically on page
                  load.
                </li>
              </ul>
            </div>
          ) : (
            <p className="help-summary">
              Opening this page never requests microphone or camera permissions. If your browser
              blocks clipboard or future call permissions, open the invite link directly in Chrome
              or Safari.
            </p>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;
