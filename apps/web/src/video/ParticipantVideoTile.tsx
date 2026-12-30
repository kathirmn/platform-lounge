import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Route } from '@platform-lounge/rtc';
import { RouteBadge } from '../room/RouteBadge';

export interface ParticipantVideoTileProps {
  readonly peerId: string;
  readonly nickname: string;
  readonly isSelf: boolean;
  readonly stream: MediaStream | null;
  readonly muted: boolean;
  readonly speaking: boolean;
  readonly handRaised: boolean;
  readonly route?: Route;
  readonly isPinned: boolean;
  readonly isHiddenLocally: boolean;
  readonly mirrored?: boolean;
  readonly fitMode?: 'cover' | 'contain';
  readonly videoFilterCss?: string;
  readonly canFlipCamera?: boolean;
  readonly cameraActive?: boolean;
  readonly localVolume?: number;
  readonly localAudioMuted?: boolean;
  readonly compact?: boolean;
  readonly testId?: string;
  readonly onTogglePin?: () => void;
  readonly onToggleHideLocally?: () => void;
  readonly onToggleMirror?: () => void;
  readonly onFlipCamera?: () => void;
  readonly onToggleCamera?: () => void;
  readonly onVolumeChange?: (volume: number) => void;
  readonly onToggleLocalMute?: () => void;
}

export function canUsePictureInPicture(): boolean {
  return (
    typeof document !== 'undefined' &&
    Boolean(
      (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled
    )
  );
}

export function canUseFullscreen(): boolean {
  return (
    typeof document !== 'undefined' &&
    Boolean(
      document.fullscreenEnabled ||
        (document as Document & { webkitFullscreenEnabled?: boolean }).webkitFullscreenEnabled
    )
  );
}

export function ParticipantVideoTile({
  peerId,
  nickname,
  isSelf,
  stream,
  muted,
  speaking,
  handRaised,
  route,
  isPinned,
  isHiddenLocally,
  mirrored = false,
  fitMode = 'cover',
  videoFilterCss,
  canFlipCamera = false,
  cameraActive = false,
  localVolume = 1,
  localAudioMuted = false,
  compact = false,
  testId = 'participant-video-tile',
  onTogglePin,
  onToggleHideLocally,
  onToggleMirror,
  onFlipCamera,
  onToggleCamera,
  onVolumeChange,
  onToggleLocalMute,
}: ParticipantVideoTileProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playBlocked, setPlayBlocked] = useState(false);
  const [inPip, setInPip] = useState(false);
  const [showControls, setShowControls] = useState(false);

  const showVideo = Boolean(stream) && !isHiddenLocally;
  const pipSupported = canUsePictureInPicture();
  const fsSupported = canUseFullscreen();

  const tryPlay = () => {
    const el = videoRef.current;
    if (!el) return;
    void el
      .play()
      .then(() => setPlayBlocked(false))
      .catch(() => setPlayBlocked(true));
  };

  useLayoutEffect(() => {
    const el = videoRef.current;
    if (!el || !showVideo || !stream) return;
    el.srcObject = stream;
    tryPlay();
    return () => {
      el.srcObject = null;
    };
  }, [showVideo, stream]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onEnter = () => setInPip(true);
    const onLeave = () => setInPip(false);
    el.addEventListener('enterpictureinpicture', onEnter);
    el.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      el.removeEventListener('enterpictureinpicture', onEnter);
      el.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [showVideo]);

  const handleFullscreen = async () => {
    const target = containerRef.current ?? videoRef.current;
    if (!target || !fsSupported) return;
    try {
      if (document.fullscreenElement === target) {
        await document.exitFullscreen?.();
      } else {
        await target.requestFullscreen?.();
      }
    } catch {
      // Gracefully ignore browser fullscreen rejection.
    }
  };

  const handlePip = async () => {
    const el = videoRef.current as
      | (HTMLVideoElement & {
          requestPictureInPicture?: () => Promise<unknown>;
        })
      | null;
    if (!el || !pipSupported || !showVideo) return;
    try {
      const doc = document as Document & {
        pictureInPictureElement?: Element | null;
        exitPictureInPicture?: () => Promise<void>;
      };
      if (doc.pictureInPictureElement === el) {
        await doc.exitPictureInPicture?.();
      } else if (typeof el.requestPictureInPicture === 'function') {
        await el.requestPictureInPicture();
      }
    } catch {
      // Gracefully ignore PiP rejection.
    }
  };

  const initials = nickname.trim().slice(0, 2).toUpperCase() || 'ST';
  const tileClasses = [
    'participant-tile',
    compact ? 'participant-tile-compact' : '',
    speaking ? 'speaking-active' : '',
    isPinned ? 'participant-tile-pinned' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article
      ref={containerRef}
      className={tileClasses}
      data-testid={testId}
      data-peer-id={peerId}
      data-mirrored={mirrored ? 'true' : 'false'}
      data-hidden-locally={isHiddenLocally ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : 'false'}
      onPointerDown={e => { if (e.pointerType === "touch") setShowControls(true); }}
      onMouseEnter={() => setShowControls(true)}
      onMouseLeave={() => setShowControls(false)}
      onFocus={() => setShowControls(true)}
    >
      <div className="participant-tile-media" data-testid="face-tile">
        {showVideo ? (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={tryPlay}
              className="participant-tile-video"
              style={{
                objectFit: fitMode,
                transform: mirrored ? 'scaleX(-1)' : undefined,
                filter: videoFilterCss && videoFilterCss !== 'none' ? videoFilterCss : undefined,
              }}
              data-testid="participant-tile-video"
            />
            {playBlocked && (
              <button
                type="button"
                className="btn btn-secondary btn-compact tile-resume-btn"
                onClick={tryPlay}
              >
                Resume video
              </button>
            )}
          </>
        ) : (
          <div className="participant-tile-avatar" data-testid="participant-tile-avatar">
            <span className={`avatar-circle${speaking ? ' avatar-pulsing' : ''}`}>{initials}</span>
            {isHiddenLocally && (
              <span className="muted-text" style={{ fontSize: '0.74rem' }}>
                Video hidden locally
              </span>
            )}
          </div>
        )}

        <div
          className={`participant-tile-overlay${showControls ? ' overlay-visible' : ''}`}
          role="toolbar"
          aria-label={`Controls for ${nickname}`}
        >
          {onTogglePin && (
            <button
              type="button"
              className={`tile-ctrl-btn${isPinned ? ' active' : ''}`}
              aria-pressed={isPinned}
              onClick={onTogglePin}
              data-testid="tile-pin-button"
              title={isPinned ? 'Unpin' : 'Pin / Spotlight'}
            >
              {isPinned ? 'Unpin' : 'Pin'}
            </button>
          )}
          {fsSupported && (
            <button
              type="button"
              className="tile-ctrl-btn"
              onClick={() => {
                void handleFullscreen();
              }}
              data-testid="tile-fullscreen-button"
              title="Fullscreen"
            >
              Full
            </button>
          )}
          {pipSupported && showVideo && (
            <button
              type="button"
              className={`tile-ctrl-btn${inPip ? ' active' : ''}`}
              aria-pressed={inPip}
              onClick={() => {
                void handlePip();
              }}
              data-testid="tile-pip-button"
              title="Picture-in-Picture"
            >
              {inPip ? 'Exit PiP' : 'PiP'}
            </button>
          )}
          {!isSelf && onToggleHideLocally && (
            <button
              type="button"
              className={`tile-ctrl-btn${isHiddenLocally ? ' active' : ''}`}
              aria-pressed={isHiddenLocally}
              onClick={onToggleHideLocally}
              data-testid="tile-hide-video-button"
              title={isHiddenLocally ? 'Show video' : 'Hide video locally'}
            >
              {isHiddenLocally ? 'Show vid' : 'Hide vid'}
            </button>
          )}
          {isSelf && onToggleMirror && (
            <button
              type="button"
              className={`tile-ctrl-btn${mirrored ? ' active' : ''}`}
              aria-pressed={mirrored}
              onClick={onToggleMirror}
              data-testid="tile-mirror-button"
              title="Toggle self mirror"
            >
              {mirrored ? 'Mirrored' : 'Unmirrored'}
            </button>
          )}
          {isSelf && onFlipCamera && (
            <button
              type="button"
              className="tile-ctrl-btn"
              disabled={!canFlipCamera || !cameraActive}
              onClick={onFlipCamera}
              data-testid="tile-flip-camera-button"
              title="Flip front / rear camera"
            >
              Flip
            </button>
          )}
          {isSelf && onToggleCamera && (
            <button
              type="button"
              className={`tile-ctrl-btn${cameraActive ? ' active' : ''}`}
              aria-pressed={cameraActive}
              onClick={onToggleCamera}
              data-testid="tile-camera-toggle-button"
            >
              {cameraActive ? 'Cam off' : 'Cam on'}
            </button>
          )}
        </div>
      </div>

      <footer className="participant-tile-footer">
        <div className="participant-tile-meta">
          <span className="participant-tile-name">
            {nickname}
            {isSelf ? ' (You)' : ''}
          </span>
          <span className="muted-text" style={{ fontSize: '0.74rem' }}>
            {muted ? 'Muted' : 'Mic on'}
          </span>
          {speaking && <span className="badge badge-success">Speaking</span>}
          {handRaised && (
            <span className="badge badge-warning" data-testid="tile-hand-badge">
              <span data-testid="hangout-hand-badge">Hand raised</span>
            </span>
          )}
          {!isSelf && route && <RouteBadge route={route} />}
        </div>

        {!isSelf && onVolumeChange && onToggleLocalMute && (
          <div className="tile-audio-row">
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={localAudioMuted ? 0 : Math.round(localVolume * 100)}
              aria-label={`Local volume for ${nickname}`}
              onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
              data-testid="tile-volume-slider"
            />
            <button
              type="button"
              className="tile-ctrl-btn"
              aria-pressed={localAudioMuted}
              onClick={onToggleLocalMute}
              data-testid="tile-local-mute-button"
            >
              {localAudioMuted ? 'Unmute' : 'Mute'}
            </button>
          </div>
        )}
      </footer>
    </article>
  );
}
