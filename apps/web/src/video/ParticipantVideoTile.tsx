import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Eye,
  FlipHorizontal2,
  Hand,
  Maximize,
  MicOff,
  Minimize2,
  Move,
  PictureInPicture2,
  Pin,
  Settings,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  Waypoints,
} from 'lucide-react';
import type { Route } from '@platform-lounge/rtc';
import { RouteBadge } from '../room/RouteBadge';
import { Avatar, IconButton, Row, RowGroup, SelectRow, Sheet, SliderRow } from '../ui/kit';
import { canUseFullscreen, canUsePictureInPicture } from './videoCapabilities';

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
  readonly cameras?: readonly { readonly deviceId: string; readonly label: string }[];
  readonly selectedCameraId?: string;
  readonly onSelectCamera?: (deviceId: string) => void;
  /** Only the floating self-view in a call can be moved or minimized. */
  readonly onMove?: () => void;
  readonly onMinimize?: () => void;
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
  cameras = [],
  selectedCameraId = '',
  onSelectCamera,
  onMove,
  onMinimize,
}: ParticipantVideoTileProps) {
  const containerRef = useRef<HTMLElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playBlocked, setPlayBlocked] = useState(false);
  const [inPip, setInPip] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsButton = useRef<HTMLButtonElement>(null);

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

  // Runs a one-off action and puts the video back in view.
  const run = (action: () => void) => () => {
    setOptionsOpen(false);
    action();
  };

  const tileClasses = [
    'vt',
    compact ? 'vt-compact' : '',
    speaking ? 'vt-speaking' : '',
    isPinned ? 'vt-pinned' : '',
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
    >
      <div className="vt-media" data-testid="face-tile">
        {showVideo ? (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              onLoadedMetadata={tryPlay}
              className="vt-video"
              style={{
                objectFit: fitMode,
                transform: mirrored ? 'scaleX(-1)' : undefined,
                filter: videoFilterCss && videoFilterCss !== 'none' ? videoFilterCss : undefined,
              }}
              data-testid="participant-tile-video"
            />
            {playBlocked && (
              <button type="button" className="btn btn-secondary vt-resume" onClick={tryPlay}>
                Tap to play
              </button>
            )}
          </>
        ) : (
          <div className="vt-avatar" data-testid="participant-tile-avatar">
            <Avatar name={nickname} speaking={speaking} />
            {isHiddenLocally && <span className="vt-hidden-note">Video hidden</span>}
          </div>
        )}
      </div>

      <div className="vt-name">
        {handRaised && (
          <span className="vt-hand" data-testid="tile-hand-badge">
            <Hand aria-hidden="true" />
            <span className="sr-only" data-testid="hangout-hand-badge">
              Hand raised
            </span>
          </span>
        )}
        {muted && <MicOff aria-hidden="true" />}
        <span className="vt-name-text" aria-hidden={isSelf || undefined}>
          {isSelf ? 'You' : nickname}
        </span>
        <span className="sr-only">
          {isSelf ? `${nickname} (You) ` : ''}
          {muted ? 'Muted' : 'Mic on'}
          {speaking ? ' Speaking' : ''}
        </span>
      </div>

      <IconButton
        icon={Settings}
        size="sm"
        className="vt-options"
        label={isSelf ? 'Your video options' : `Video options for ${nickname}`}
        aria-haspopup="dialog"
        aria-expanded={optionsOpen}
        buttonRef={optionsButton}
        onClick={() => setOptionsOpen((v) => !v)}
        data-testid="tile-options-button"
      />

      {optionsOpen && (
        <Sheet
          title={isSelf ? 'Your video' : nickname}
          anchor={optionsButton}
          onClose={() => setOptionsOpen(false)}
          testId="tile-options-sheet"
        >
          {!isSelf && onVolumeChange && onToggleLocalMute && (
            <RowGroup label="Sound">
              <SliderRow
                icon={Volume2}
                label="Volume"
                ariaLabel={`Local volume for ${nickname}`}
                value={localAudioMuted ? 0 : localVolume}
                onChange={onVolumeChange}
                testId="tile-volume-slider"
              />
              <Row
                icon={VolumeX}
                label="Mute for me"
                on={localAudioMuted}
                onClick={onToggleLocalMute}
                data-testid="tile-local-mute-button"
              />
            </RowGroup>
          )}

          {isSelf && (onToggleCamera || onToggleMirror || onFlipCamera) && (
            <RowGroup label="Camera">
              {onToggleCamera && (
                <Row
                  icon={cameraActive ? Video : VideoOff}
                  label="Camera"
                  on={cameraActive}
                  onClick={onToggleCamera}
                  data-testid="tile-camera-toggle-button"
                />
              )}
              {onToggleMirror && (
                <Row
                  icon={FlipHorizontal2}
                  label="Mirror my video"
                  on={mirrored}
                  onClick={onToggleMirror}
                  data-testid="tile-mirror-button"
                />
              )}
              {onFlipCamera && (
                <Row
                  icon={SwitchCamera}
                  label="Flip camera"
                  disabled={!canFlipCamera || !cameraActive}
                  onClick={onFlipCamera}
                  data-testid="tile-flip-camera-button"
                />
              )}
              {onSelectCamera && cameraActive && cameras.length > 1 && (
                <SelectRow
                  icon={Video}
                  label="Camera device"
                  value={selectedCameraId}
                  options={cameras.map((c) => ({ value: c.deviceId, label: c.label }))}
                  onChange={onSelectCamera}
                  testId="camera-device-select"
                />
              )}
            </RowGroup>
          )}

          <RowGroup label="View">
            {onTogglePin && (
              <Row
                icon={Pin}
                label={isPinned ? 'Unpin' : 'Pin'}
                onClick={run(onTogglePin)}
                data-testid="tile-pin-button"
              />
            )}
            {onMove && (
              <Row icon={Move} label="Move to next corner" onClick={onMove} data-testid="call-pip-move" />
            )}
            {onMinimize && (
              <Row
                icon={Minimize2}
                label="Minimize"
                onClick={run(onMinimize)}
                data-testid="call-pip-minimize"
              />
            )}
            {pipSupported && showVideo && (
              <Row
                icon={PictureInPicture2}
                label={inPip ? 'Exit Picture in Picture' : 'Picture in Picture'}
                onClick={run(() => void handlePip())}
                data-testid="tile-pip-button"
              />
            )}
            {fsSupported && (
              <Row
                icon={Maximize}
                label="Full screen"
                onClick={run(() => void handleFullscreen())}
                data-testid="tile-fullscreen-button"
              />
            )}
            {!isSelf && onToggleHideLocally && (
              <Row
                icon={Eye}
                label="Show their video"
                on={!isHiddenLocally}
                onClick={onToggleHideLocally}
                data-testid="tile-hide-video-button"
              />
            )}
          </RowGroup>

          {!isSelf && route && route !== 'unverified' && (
            <RowGroup label="Connection">
              <div className="row">
                <Waypoints aria-hidden="true" />
                <span className="row-label">Connection</span>
                <span className="row-value">
                  <RouteBadge route={route} />
                </span>
              </div>
            </RowGroup>
          )}
        </Sheet>
      )}
    </article>
  );
}
