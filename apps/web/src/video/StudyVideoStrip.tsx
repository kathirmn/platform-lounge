import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, UserPlus } from 'lucide-react';
import type { PeerInfo } from '@platform-lounge/protocol';
import type { Route } from '@platform-lounge/rtc';
import { Avatar } from '../ui/kit';
import { ParticipantVideoTile } from './ParticipantVideoTile';

export interface StudyVideoStripProps {
  readonly hangout?: boolean;
  readonly activePeerId: string;
  readonly peers: readonly PeerInfo[];
  readonly localFaceStream: MediaStream | null;
  readonly faceCameraActive: boolean;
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
  readonly inviteCopied?: boolean;
  readonly onInvite?: () => void;
  readonly onToggleCamera: () => void;
  readonly onFlipCamera: () => void;
  readonly onToggleMirror: () => void;
  readonly onSelectCamera: (deviceId: string) => void;
  readonly onPeerVolumeChange: (peerId: string, volume: number) => void;
  readonly onPeerLocalMuteToggle: (peerId: string) => void;
}

export function StudyVideoStrip({
  hangout = false,
  activePeerId,
  peers,
  localFaceStream,
  faceCameraActive,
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
  inviteCopied = false,
  onInvite,
  onToggleCamera,
  onFlipCamera,
  onToggleMirror,
  onSelectCamera,
  onPeerVolumeChange,
  onPeerLocalMuteToggle,
}: StudyVideoStripProps) {
  const [stripPref, setStripPref] = useState<boolean | null>(null);
  const stripVisible = stripPref ?? (hangout || faceCameraActive || Object.values(remoteFaceActive).some(Boolean));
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

  const alone = peers.length === 1;
  const names = peers.map((p) => (p.peerId === activePeerId ? 'You' : p.nickname)).join(', ');

  return (
    <section
      className={`strip${stripVisible ? '' : ' strip-collapsed'}`}
      aria-label="Participant videos"
      data-testid="study-video-strip"
    >
      {faceCameraError && (
        <div className="feedback feedback-error" role="alert" data-testid="study-camera-error">
          {faceCameraError}
        </div>
      )}

      {stripVisible && (
        <div
          className={`strip-tiles${activePinned ? ' has-pinned' : ''}`}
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
                cameras={videoInputDevices}
                selectedCameraId={selectedCameraId}
                onSelectCamera={isSelf ? onSelectCamera : undefined}
                onToggleLocalMute={!isSelf ? () => onPeerLocalMuteToggle(peer.peerId) : undefined}
              />
            );
          })}
          {alone && onInvite && (
            <button type="button" className="strip-invite" onClick={onInvite} data-testid="strip-invite">
              {inviteCopied ? <Check aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
              <span>{inviteCopied ? 'Link copied' : 'Invite someone'}</span>
            </button>
          )}
        </div>
      )}

      <button
        type="button"
        className="strip-toggle"
        aria-expanded={stripVisible}
        aria-label={stripVisible ? 'Hide videos' : 'Show videos'}
        onClick={() => setStripPref(!stripVisible)}
        data-testid="toggle-study-video-strip"
      >
        {!stripVisible && (
          <>
            <span className="strip-avatars">
              {peers.map((p) => (
                <Avatar key={p.peerId} name={p.nickname} speaking={Boolean(speakingByPeer[p.peerId])} />
              ))}
            </span>
            <span className="strip-names">{names}</span>
          </>
        )}
        {stripVisible ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
      </button>

      {!stripVisible && alone && onInvite && (
        <button type="button" className="btn btn-primary btn-compact" onClick={onInvite} data-testid="strip-invite">
          {inviteCopied ? <Check aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
          {inviteCopied ? 'Link copied' : 'Invite'}
        </button>
      )}
    </section>
  );
}
