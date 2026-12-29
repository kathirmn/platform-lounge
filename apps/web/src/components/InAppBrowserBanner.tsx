import type { InAppBrowserDetection } from '../lib/inAppBrowser';

interface InAppBrowserBannerProps {
  readonly detection: InAppBrowserDetection;
  readonly copyLabel: string;
  readonly copyStatus: 'idle' | 'copied' | 'denied';
  readonly onCopyInvite: () => void;
  readonly onContinueAnyway: () => void;
}

export function InAppBrowserBanner({
  detection,
  copyLabel,
  copyStatus,
  onCopyInvite,
  onContinueAnyway,
}: InAppBrowserBannerProps) {
  if (!detection.isInApp) {
    return null;
  }

  const sourceLabel = detection.appName ?? 'an in-app browser';

  return (
    <aside
      className="banner banner-warning"
      role="region"
      aria-label="In-app browser notice"
      data-testid="in-app-browser-banner"
    >
      <div className="banner-header">
        <span className="badge badge-warning">In-app browser detected</span>
        <h2 className="banner-title">Open in {detection.suggestedBrowser} for study rooms</h2>
      </div>
      <p className="banner-body">
        You opened this link inside {sourceLabel}. Messaging app browsers often block audio,
        camera, or clipboard access. {detection.instructions}
      </p>
      <div className="action-row">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onCopyInvite}
          data-testid="banner-copy-invite"
        >
          {copyStatus === 'copied' ? 'Invite copied' : copyLabel}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onContinueAnyway}
          data-testid="banner-continue-anyway"
        >
          Continue anyway
        </button>
      </div>
    </aside>
  );
}
