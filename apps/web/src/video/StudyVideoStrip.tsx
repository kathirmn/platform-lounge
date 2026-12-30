import { useState } from 'react';
import type { PeerInfo } from '@platform-lounge/protocol';
import type { Route } from '@platform-lounge/rtc';
import { ParticipantVideoTile } from './ParticipantVideoTile';

export interface StudyVideoStripProps {
  readonly activePeerId: string;
  readonly peers: readonly PeerInfo[];
  readonly localFaceStream: MediaStream | null;
  readonly faceCameraActive: boolean;
  readonly faceCameraBusy: boolean;
  readonly faceCameraError: string | null;
  readonly selfMirrored: boolean;
  readonly canFlipCamera: boolean;
  readonly videoInputDevices: readonly { readonly deviceId: string; readonly label: string }[];
  readonly selectedCameraId: string;
  readonly remoteFaceStreams: Readonly<Record<string, MediaStream>>;
  readonly remoteFaceActive: Readonly<Record<string, boolean>>;
  readonly remoteMicMuted: Readonly<Record<string, boolean>>;
  readonly localMuted: boolean;
  readonly speakingByPeer: Readonly<Record<string, boolean>>;
  readonly raisedHands: Readonly<Record<string, boolean>>;
  readonly routes: Readonly<Record<string, Route>>;
  readonly peerVolumes: Readonly<Record<string, number>>;
  readonly peerLocalMuted: Readonly<Record<string, boolean>>;
  readonly onToggleCamera: () => void;
  readonly onFlipCamera: () => void;
  readonly onToggleMirror: () => void;
  readonly onSelectCamera: (deviceId: string) => void;
  readonly onPeerVolumeChange: (peerId: string, volume: number) => void;
  readonly onPeerLocalMuteToggle: (peerId: string) => void;
}

export function StudyVideoStrip({
  activePeerId,
  peers,
  localFaceStream,
  faceCameraActive,
  faceCameraBusy,
  faceCameraError,
  selfMirrored,
  canFlipCamera,
  videoInputDevices,
  selectedCameraId,
  remoteFaceStreams,
  remoteFaceActive,
  remoteMicMuted,
  localMuted,
  speakingByPeer,
  raisedHands,
  routes,
  peerVolumes,
  peerLocalMuted,
  onToggleCamera,
  onFlipCamera,
  onToggleMirror,
  onSelectCamera,
  onPeerVolumeChange,
  onPeerLocalMuteToggle,
}: StudyVideoStripProps) {
  const anyCameraActive =
    faceCameraActive || Object.values(remoteFaceActive).some((active) => Boolean(active));
  const [stripPref, setStripPref] = useState<boolean | null>(null);
  const stripVisible = stripPref ?? anyCameraActive;
  const [pinnedPeerId, setPinnedPeerId] = useState<string | null>(null);
  const [hiddenPeers, setHiddenPeers] = useState<Record<string, boolean>>({});

  const toggleHidePeer = (peerId: string) => {
    setHiddenPeers((prev) => ({ ...prev, [peerId]: !prev[peerId] }));
  };

  const activePinned =
    pinnedPeerId && peers.some((p) => p.peerId === pinnedPeerId) ? pinnedPeerId : null;
  const orderedPeers = activePinned
    ? [...peers].sort((a, b) => (a.peerId === activePinned ? -1 : b.peerId === activePinned ? 1 : 0))
    : peers;

  return (
    <section
      className="study-video-strip"
      aria-label="Study room face videos"
      data-testid="study-video-strip"
    >
      <div className="study-video-strip-bar">
        <div className="action-row">
          <button
            type="button"
            className={`btn btn-compact ${faceCameraActive ? 'btn-secondary' : 'btn-primary'}`}
            disabled={faceCameraBusy}
            onClick={onToggleCamera}
            data-testid="study-camera-toggle"
          >
            {faceCameraActive ? 'Camera off' : 'Turn on camera'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            aria-expanded={stripVisible}
            onClick={() => setStripPref((prev) => !(prev ?? anyCameraActive))}
            data-testid="toggle-study-video-strip"
          >
            {stripVisible ? 'Hide videos' : 'Show videos'}
          </button>
          {faceCameraActive && (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                disabled={!canFlipCamera}
                onClick={onFlipCamera}
                data-testid="study-flip-camera"
              >
                Flip camera
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                aria-pressed={selfMirrored}
                onClick={onToggleMirror}
                data-testid="study-mirror-toggle"
              >
                {selfMirrored ? 'Mirror: On' : 'Mirror: Off'}
              </button>
            </>
          )}
          {faceCameraActive && videoInputDevices.length > 0 && (
            <select
              className="mic-select"
              aria-label="Camera device"
              value={selectedCameraId}
              onChange={(e) => onSelectCamera(e.target.value)}
              data-testid="camera-device-select"
            >
              {videoInputDevices.map((dev) => (
                <option key={dev.deviceId} value={dev.deviceId}>
                  {dev.label}
                </option>
              ))}
            </select>
          )}
        </div>
        <span className="muted-text" style={{ fontSize: '0.78rem' }}>
          360p · voice &amp; pages first
        </span>
      </div>

      {faceCameraError && (
        <div className="feedback feedback-error" role="alert" data-testid="study-camera-error">
          {faceCameraError}
        </div>
      )}

      {stripVisible && (
        <div
          className={`study-video-grid${activePinned ? ' has-pinned' : ''}`}
          data-testid="study-video-grid"
        >
          {orderedPeers.map((peer) => {
            const isSelf = peer.peerId === activePeerId;
            const stream = isSelf
              ? localFaceStream
              : remoteFaceActive[peer.peerId]
                ? (remoteFaceStreams[peer.peerId] ?? null)
                : null;
            return (
              <ParticipantVideoTile
                key={peer.peerId}
                peerId={peer.peerId}
                nickname={peer.nickname}
                isSelf={isSelf}
                stream={stream}
                muted={isSelf ? localMuted : (remoteMicMuted[peer.peerId] ?? true)}
                speaking={Boolean(speakingByPeer[peer.peerId])}
                handRaised={Boolean(raisedHands[peer.peerId])}
                route={routes[peer.peerId]}
                isPinned={activePinned === peer.peerId}
                isHiddenLocally={Boolean(hiddenPeers[peer.peerId])}
                mirrored={isSelf ? selfMirrored : false}
                canFlipCamera={canFlipCamera}
                cameraActive={faceCameraActive}
                localVolume={peerVolumes[peer.peerId] ?? 1}
                localAudioMuted={Boolean(peerLocalMuted[peer.peerId])}
                compact={activePinned !== peer.peerId}
                onTogglePin={() =>
                  setPinnedPeerId((prev) => (prev === peer.peerId ? null : peer.peerId))
                }
                onToggleHideLocally={!isSelf ? () => toggleHidePeer(peer.peerId) : undefined}
                onToggleMirror={isSelf ? onToggleMirror : undefined}
                onFlipCamera={isSelf ? onFlipCamera : undefined}
                onToggleCamera={isSelf ? onToggleCamera : undefined}
                onVolumeChange={!isSelf ? (vol) => onPeerVolumeChange(peer.peerId, vol) : undefined}
                onToggleLocalMute={!isSelf ? () => onPeerLocalMuteToggle(peer.peerId) : undefined}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}
