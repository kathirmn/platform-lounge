import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  SquadStore,
  reactions,
  type PeerInfo,
  type RoomMode,
  type SocialKind,
} from '@platform-lounge/protocol';
import { watchScreen, type Route, type StudyPeerConnection } from '@platform-lounge/rtc';
import {
  AudioLines,
  BookOpen,
  Check,
  Clapperboard,
  Copy,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  MonitorUp,
  MonitorX,
  PhoneOff,
  Settings,
  Sparkles,
  SwitchCamera,
  UserPlus,
  Video,
  VideoOff,
} from 'lucide-react';
import { Avatar, IconButton, Row, RowGroup, SelectRow, Sheet } from '../ui/kit';
import { ParticipantVideoTile } from '../video/ParticipantVideoTile';
import {
  CALL_VIDEO_FILTERS,
  formatCallDuration,
  getCallVideoFilterCss,
  shouldAutoHideCallControls,
  snapPipToCorner,
  type CallVideoFilterId,
  type PipCorner,
} from './callHelpers';
import './call.css';

export interface VideoCallWorkspaceProps {
  readonly roomCode: string;
  readonly isHost: boolean;
  readonly roomLocked: boolean;
  readonly hasInviteUrl: boolean;
  readonly me: string;
  readonly peers: readonly PeerInfo[];
  readonly links: Map<string, StudyPeerConnection>;
  readonly states: Readonly<Record<string, string>>;
  readonly routes: Readonly<Record<string, Route>>;
  readonly connected: boolean;
  readonly isMuted: boolean;
  readonly pushToTalkActive: boolean;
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
  readonly speakingByPeer: Readonly<Record<string, boolean>>;
  readonly raisedHands: Readonly<Record<string, boolean>>;
  readonly presenter: string | null;
  readonly peerVolumes: Readonly<Record<string, number>>;
  readonly peerLocalMuted: Readonly<Record<string, boolean>>;
  readonly onToggleMic: () => void;
  readonly onToggleCamera: () => void;
  readonly onStopCamera: () => void;
  readonly onFlipCamera: () => void;
  readonly onToggleMirror: () => void;
  readonly onSelectCamera: (deviceId: string) => void;
  readonly onCopyInvite: () => void;
  readonly onSwitchMode: (mode: RoomMode) => void;
  readonly onToggleLock: () => void;
  readonly onClaimStage: (active: boolean) => boolean;
  readonly onPeerVolumeChange: (peerId: string, volume: number) => void;
  readonly onPeerLocalMuteToggle: (peerId: string) => void;
  readonly onLeaveRoom: () => void;
}

function ScreenPlayback({ stream, audio = false }: { stream: MediaStream; audio?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    void el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={!audio} hidden={audio} />;
}

export function VideoCallWorkspace({
  roomCode,
  isHost,
  roomLocked,
  hasInviteUrl,
  me,
  peers,
  links,
  states,
  routes,
  connected,
  isMuted,
  pushToTalkActive,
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
  speakingByPeer,
  raisedHands,
  presenter,
  peerVolumes,
  peerLocalMuted,
  onToggleMic,
  onToggleCamera,
  onStopCamera,
  onFlipCamera,
  onToggleMirror,
  onSelectCamera,
  onCopyInvite,
  onSwitchMode,
  onToggleLock,
  onClaimStage,
  onPeerVolumeChange,
  onPeerLocalMuteToggle,
  onLeaveRoom,
}: VideoCallWorkspaceProps) {
  const stageRef = useRef<HTMLElement | null>(null);
  const [startedAt] = useState(() => Date.now());
  const [elapsedMs, setElapsedMs] = useState(0);
  const [fitMode, setFitMode] = useState<'cover' | 'contain'>('cover');
  const [videoFilter, setVideoFilter] = useState<CallVideoFilterId>('none');
  const [audioOnly, setAudioOnly] = useState(false);
  const [pinnedPeerId, setPinnedPeerId] = useState<string | null>(null);
  const [hiddenPeers, setHiddenPeers] = useState<Record<string, boolean>>({});
  const [pipCorner, setPipCorner] = useState<PipCorner>(() => window.innerWidth < 768 ? 'top-right' : 'bottom-right');
  const [pipMinimized, setPipMinimized] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState<'code' | 'invite' | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragPosRef = useRef<{ x: number; y: number } | null>(null);
  const dragOffsetRef = useRef<{ dx: number; dy: number; width: number; height: number } | null>(
    null
  );

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(id);
  }, [copied]);

  const cyclePipCorner = useCallback(() => {
    const order: readonly PipCorner[] = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
    setPipCorner((prev) => order[(order.indexOf(prev) + 1) % order.length]!);
  }, []);

  // Auto-hide controls after 4s of inactivity when video is active.
  const [lastActivityAt, setLastActivityAt] = useState(() => Date.now());
  const [focusInsideControls, setFocusInsideControls] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Live P2P reactions & screen share.
  const [store] = useState(() => new SquadStore());
  const [floatingReactions, setFloatingReactions] = useState<Record<string, string>>({});
  const reactionTimersRef = useRef(new Set<number>());
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const releaseScreenRef = useRef<(() => void) | null>(null);
  const [screenNotice, setScreenNotice] = useState('');
  const canShareScreen = Boolean(navigator.mediaDevices?.getDisplayMedia);

  useEffect(() => {
    const id = window.setInterval(() => {
      const now = Date.now();
      setElapsedMs(now - startedAt);
      setNowTick(now);
    }, 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  const acceptSocial = useCallback(
    (senderId: string, kind: SocialKind, raw: unknown) => {
      if (kind !== 'hangout-reaction') return false;
      const frame = store.accept(senderId, kind, raw);
      if (!frame) return false;
      const key = `${senderId}:${frame.messageId}`;
      setFloatingReactions((prev) => ({ ...prev, [key]: frame.text }));
      const timer = window.setTimeout(() => {
        reactionTimersRef.current.delete(timer);
        setFloatingReactions((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, 2200);
      reactionTimersRef.current.add(timer);
      return true;
    },
    [store]
  );

  useEffect(() => {
    const current = Array.from(links);
    for (const [id, pc] of current) {
      pc.enableHangout();
      pc.hangout.onSocial = (kind, raw) => acceptSocial(id, kind, raw);
      pc.hangout.setDisplay(presenter === me ? screenStream : null);
    }
    return () => {
      for (const [, pc] of current) {
        pc.hangout.onSocial = undefined;
      }
    };
  }, [acceptSocial, links, me, peers, presenter, screenStream, states]);

  const stopScreenShare = useCallback(
    (releaseStage = true) => {
      releaseScreenRef.current?.();
      releaseScreenRef.current = null;
      setScreenStream(null);
      links.forEach((pc) => pc.hangout.setDisplay(null));
      if (releaseStage) onClaimStage(false);
    },
    [links, onClaimStage]
  );

  useEffect(() => {
    const timers = reactionTimersRef.current;
    return () => {
      stopScreenShare(false);
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
    };
  }, [stopScreenShare]);

  const startScreenShare = async () => {
    setScreenNotice('');
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24 } },
        audio: true,
      });
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === 'ended' || !onClaimStage(true)) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      setScreenStream(stream);
      releaseScreenRef.current = watchScreen(stream, () => {
        releaseScreenRef.current = null;
        stopScreenShare(true);
      });
    } catch {
      setScreenNotice('Screen sharing cancelled or unavailable.');
    }
  };

  const sendReaction = (emoji: string) => {
    const raw = JSON.stringify({
      v: 1,
      messageId: crypto.randomUUID(),
      text: emoji,
      sentAt: Date.now(),
    });
    if (!acceptSocial(me, 'hangout-reaction', raw)) return;
    links.forEach((pc) => pc.hangout.send('hangout-reaction', raw));
  };

  const handleToggleAudioOnly = () => {
    const next = !audioOnly;
    setAudioOnly(next);
    if (next && faceCameraActive) {
      onStopCamera();
    }
  };

  const remotePeers = useMemo(() => peers.filter((p) => p.peerId !== me), [me, peers]);
  const selfPeer = useMemo(() => peers.find((p) => p.peerId === me) ?? null, [me, peers]);
  const isOneOnOne = remotePeers.length === 1 && !presenter;

  const hasAnyActiveVideo =
    !audioOnly &&
    (faceCameraActive ||
      remotePeers.some((p) => Boolean(remoteFaceActive[p.peerId] && remoteFaceStreams[p.peerId])));

  const controlsHidden = shouldAutoHideCallControls({
    hasActiveVideo: hasAnyActiveVideo,
    audioOnly,
    focusInsideControls,
    idleMs: nowTick - lastActivityAt,
  });

  // Keep the controls up for keyboard users only; a tapped button also keeps focus.
  const onControlsFocus = (e: React.FocusEvent) => {
    if ((e.target as HTMLElement).matches(':focus-visible')) setFocusInsideControls(true);
    markActivity();
  };

  const markActivity = () => {
    setLastActivityAt(Date.now());
  };

  const filterCss = getCallVideoFilterCss(videoFilter);

  // Draggable PiP pointer handlers.
  const handlePipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const stage = stageRef.current;
    if (!stage) return;
    const stageRect = stage.getBoundingClientRect();
    const pipRect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragOffsetRef.current = {
      dx: e.clientX - pipRect.left,
      dy: e.clientY - pipRect.top,
      width: pipRect.width,
      height: pipRect.height,
    };
    const initial = {
      x: pipRect.left - stageRect.left,
      y: pipRect.top - stageRect.top,
    };
    dragPosRef.current = initial;
    setDragPos(initial);
    markActivity();
  };

  const handlePipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const info = dragOffsetRef.current;
    const stage = stageRef.current;
    if (!info || !stage) return;
    const stageRect = stage.getBoundingClientRect();
    const x = Math.max(8, Math.min(stageRect.width - info.width - 8, e.clientX - stageRect.left - info.dx));
    const y = Math.max(8, Math.min(stageRect.height - info.height - 8, e.clientY - stageRect.top - info.dy));
    const next = { x, y };
    dragPosRef.current = next;
    setDragPos(next);
  };

  const handlePipPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const info = dragOffsetRef.current;
    const stage = stageRef.current;
    const finalPos = dragPosRef.current;
    if (!info || !stage || !finalPos) return;
    const stageRect = stage.getBoundingClientRect();
    const centerX = finalPos.x + info.width / 2;
    const centerY = finalPos.y + info.height / 2;
    const nextCorner = snapPipToCorner({
      centerX,
      centerY,
      stageWidth: stageRect.width,
      stageHeight: stageRect.height,
    });
    const pip = e.currentTarget;
    const from = pip.getBoundingClientRect();
    requestAnimationFrame(() => {
      const to = pip.getBoundingClientRect();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        pip.animate([{transform: `translate(${from.left-to.left}px,${from.top-to.top}px) scale(.96)`},
          {transform:'none'}], {duration:320, easing:'cubic-bezier(.22,1,.36,1)'});
      }
    });
    setPipCorner(nextCorner);
    dragPosRef.current = null;
    setDragPos(null);
    dragOffsetRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore if pointer capture already released.
    }
  };

  const featuredRemoteScreen = presenter
    ? presenter === me
      ? screenStream
      : (links.get(presenter)?.hangout.stream('screen') ?? null)
    : null;
  const featuredTabAudio =
    presenter && presenter !== me ? (links.get(presenter)?.hangout.stream('tab') ?? null) : null;

  // For group calls, prioritize pinned peer, then active speaker.
  const activeEmphasizedId =
    (pinnedPeerId && peers.some((p) => p.peerId === pinnedPeerId) ? pinnedPeerId : null) ??
    peers.find((p) => p.peerId !== me && speakingByPeer[p.peerId])?.peerId ??
    null;

  const groupPeers = activeEmphasizedId
    ? [...peers].sort((a, b) =>
        a.peerId === activeEmphasizedId ? -1 : b.peerId === activeEmphasizedId ? 1 : 0
      )
    : peers;

  const effectiveMuted = isMuted && !pushToTalkActive;

  return (
    <section
      ref={stageRef}
      className="call-stage"
      aria-label="Video Call workspace"
      data-testid="video-call-workspace"
      data-controls-hidden={controlsHidden ? 'true' : 'false'}
      onPointerMove={markActivity}
      onPointerDown={markActivity}
    >
      {/* Single top status pill inside safe insets */}
      <header
        className={`call-glass-top${controlsHidden && !optionsOpen ? ' call-controls-hidden' : ''}`}
        onFocusCapture={onControlsFocus}
        onBlurCapture={() => setFocusInsideControls(false)}
        data-testid="call-glass-header"
      >
        <div className="call-pill">
          <button
            type="button"
            className="call-code"
            aria-label={`Copy room code ${roomCode}`}
            title="Copy room code"
            onClick={() =>
              void navigator.clipboard
                ?.writeText(roomCode)
                .then(() => setCopied('code'))
                .catch(() => undefined)
            }
            data-testid="copy-code-button"
          >
            <span data-testid="live-room-code">{roomCode}</span>
            {copied === 'code' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          </button>
          <span className="call-time" data-testid="call-duration">
            {formatCallDuration(elapsedMs)}
          </span>
          {roomLocked && (
            <span className="call-flag" data-testid="room-locked-badge">
              <Lock aria-hidden="true" />
              <span className="sr-only">Locked</span>
            </span>
          )}
          {audioOnly && (
            <span className="call-flag" data-testid="call-audio-only-badge">
              <AudioLines aria-hidden="true" />
              Audio only
            </span>
          )}
        </div>
      </header>

      {/* Screen share stage if active */}
      {presenter && featuredRemoteScreen && (
        <div className="call-screen-banner" data-testid="call-screen-stage">
          <span className="live-tag">SHARING SCREEN</span>
          <ScreenPlayback stream={featuredRemoteScreen} />
          {featuredTabAudio && <ScreenPlayback stream={featuredTabAudio} audio />}
        </div>
      )}

      {/* Main Cinema Stage: 1-on-1 full-bleed OR 3-4 group adaptive grid */}
      {isOneOnOne && remotePeers[0] ? (
        <div className="call-stage-single" data-testid="call-one-on-one-stage">
          {(() => {
            const remote = remotePeers[0]!;
            const remoteStream =
              !audioOnly && remoteFaceActive[remote.peerId]
                ? (remoteFaceStreams[remote.peerId] ?? null)
                : null;
            return (
              <ParticipantVideoTile
                peerId={remote.peerId}
                nickname={remote.nickname}
                isSelf={false}
                stream={remoteStream}
                muted={remoteMicMuted[remote.peerId] ?? true}
                speaking={Boolean(speakingByPeer[remote.peerId])}
                handRaised={Boolean(raisedHands[remote.peerId])}
                route={routes[remote.peerId]}
                isPinned={false}
                isHiddenLocally={audioOnly || Boolean(hiddenPeers[remote.peerId])}
                fitMode={fitMode}
                localVolume={peerVolumes[remote.peerId] ?? 1}
                localAudioMuted={Boolean(peerLocalMuted[remote.peerId])}
                testId="call-remote-tile"
                onToggleHideLocally={() =>
                  setHiddenPeers((prev) => ({ ...prev, [remote.peerId]: !prev[remote.peerId] }))
                }
                onVolumeChange={(vol) => onPeerVolumeChange(remote.peerId, vol)}
                onToggleLocalMute={() => onPeerLocalMuteToggle(remote.peerId)}
              />
            );
          })()}

          {/* Draggable corner-snapping self-view PiP card */}
          {selfPeer && (
            <div
              className={`call-self-pip corner-${pipCorner}${dragPos ? ' dragging' : ''}${
                pipMinimized ? ' call-self-pip-minimized' : ''
              }`}
              style={
                dragPos
                  ? { top: `${dragPos.y}px`, left: `${dragPos.x}px`, right: 'auto', bottom: 'auto' }
                  : undefined
              }
              data-testid="call-self-pip"
              data-corner={pipCorner}
              onPointerDown={handlePipPointerDown}
              onPointerMove={handlePipPointerMove}
              onPointerUp={handlePipPointerUp}
              onPointerCancel={handlePipPointerUp}
            >
              {pipMinimized ? (
                <button
                  type="button"
                  className="call-pip-restore"
                  aria-label="Show my video"
                  title="Show my video"
                  onClick={() => setPipMinimized(false)}
                  data-testid="call-pip-minimize"
                >
                  <Avatar name={selfPeer.nickname} speaking={Boolean(speakingByPeer[selfPeer.peerId])} />
                </button>
              ) : (
                <ParticipantVideoTile
                  peerId={selfPeer.peerId}
                  nickname={selfPeer.nickname}
                  isSelf
                  stream={audioOnly ? null : localFaceStream}
                  muted={effectiveMuted}
                  speaking={Boolean(speakingByPeer[selfPeer.peerId])}
                  handRaised={Boolean(raisedHands[selfPeer.peerId])}
                  isPinned={false}
                  isHiddenLocally={audioOnly}
                  mirrored={selfMirrored}
                  videoFilterCss={filterCss}
                  canFlipCamera={canFlipCamera}
                  cameraActive={faceCameraActive}
                  compact
                  testId="call-self-tile"
                  onToggleMirror={onToggleMirror}
                  onFlipCamera={onFlipCamera}
                  onToggleCamera={onToggleCamera}
                  cameras={videoInputDevices}
                  selectedCameraId={selectedCameraId}
                  onSelectCamera={onSelectCamera}
                  onMove={cyclePipCorner}
                  onMinimize={() => setPipMinimized(true)}
                />
              )}
            </div>
          )}
        </div>
      ) : (
        <div
          className={`call-group-grid${activeEmphasizedId ? ' has-emphasis' : ''}`}
          data-testid="call-group-grid"
        >
          {groupPeers.map((peer) => {
            const isSelf = peer.peerId === me;
            const stream = audioOnly
              ? null
              : isSelf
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
                muted={isSelf ? effectiveMuted : (remoteMicMuted[peer.peerId] ?? true)}
                speaking={Boolean(speakingByPeer[peer.peerId])}
                handRaised={Boolean(raisedHands[peer.peerId])}
                route={routes[peer.peerId]}
                isPinned={activeEmphasizedId === peer.peerId}
                isHiddenLocally={audioOnly || Boolean(hiddenPeers[peer.peerId])}
                mirrored={isSelf ? selfMirrored : false}
                fitMode={fitMode}
                videoFilterCss={isSelf ? filterCss : undefined}
                canFlipCamera={canFlipCamera}
                cameraActive={faceCameraActive}
                localVolume={peerVolumes[peer.peerId] ?? 1}
                localAudioMuted={Boolean(peerLocalMuted[peer.peerId])}
                testId={isSelf ? 'call-self-tile' : 'call-remote-tile'}
                onTogglePin={() =>
                  setPinnedPeerId((prev) => (prev === peer.peerId ? null : peer.peerId))
                }
                onToggleHideLocally={
                  !isSelf
                    ? () =>
                        setHiddenPeers((prev) => ({
                          ...prev,
                          [peer.peerId]: !prev[peer.peerId],
                        }))
                    : undefined
                }
                onToggleMirror={isSelf ? onToggleMirror : undefined}
                onFlipCamera={isSelf ? onFlipCamera : undefined}
                onToggleCamera={isSelf ? onToggleCamera : undefined}
                cameras={videoInputDevices}
                selectedCameraId={selectedCameraId}
                onSelectCamera={isSelf ? onSelectCamera : undefined}
                onVolumeChange={!isSelf ? (vol) => onPeerVolumeChange(peer.peerId, vol) : undefined}
                onToggleLocalMute={!isSelf ? () => onPeerLocalMuteToggle(peer.peerId) : undefined}
              />
            );
          })}
        </div>
      )}

      {remotePeers.length === 0 && (
        <div className={faceCameraActive ? 'call-waiting call-waiting-low' : 'call-waiting'}>
          <strong>Waiting for others</strong>
          <span>Share the link and they can join from any browser.</span>
          {hasInviteUrl && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                onCopyInvite();
                setCopied('invite');
              }}
            >
              {copied === 'invite' ? <Check aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
              {copied === 'invite' ? 'Link copied' : 'Copy invite link'}
            </button>
          )}
        </div>
      )}

      {/* Full-screen floating P2P reactions */}
      <div className="call-floating-reactions" aria-hidden="true">
        {Object.entries(floatingReactions).map(([key, emoji]) => (
          <span key={key} className="call-floating-emoji" data-testid="call-floating-reaction">
            {emoji}
          </span>
        ))}
      </div>

      {(faceCameraError || screenNotice) && (
        <div className="feedback feedback-error call-inline-error" role="alert">
          {faceCameraError || screenNotice}
        </div>
      )}

      {optionsOpen && (
        <Sheet
          title="Call options"
          anchor={optionsButton}
          onClose={() => setOptionsOpen(false)}
          testId="call-options-popover"
        >
          <div className="reaction-row" role="group" aria-label="Live reactions">
            {reactions.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="reaction"
                disabled={!connected}
                onClick={() => sendReaction(emoji)}
                data-testid={`call-reaction-${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>

          <RowGroup label="Picture">
            <Row
              icon={Maximize2}
              label="Fill the screen"
              on={fitMode === 'cover'}
              onClick={() => setFitMode((prev) => (prev === 'cover' ? 'contain' : 'cover'))}
              data-testid="call-fit-toggle"
            />
            <Row
              icon={AudioLines}
              label="Audio only"
              on={audioOnly}
              onClick={handleToggleAudioOnly}
              data-testid="call-audio-only-toggle"
            />
            <SelectRow
              icon={Sparkles}
              label="Video filter"
              value={videoFilter}
              options={CALL_VIDEO_FILTERS.map((f) => ({ value: f.id, label: f.label }))}
              onChange={(id) => setVideoFilter(id as CallVideoFilterId)}
              testId="call-filter-select"
            />
            {faceCameraActive && videoInputDevices.length > 1 && (
              <SelectRow
                icon={Video}
                label="Camera device"
                value={selectedCameraId}
                options={videoInputDevices.map((d) => ({ value: d.deviceId, label: d.label }))}
                onChange={onSelectCamera}
                testId="call-camera-device-select"
              />
            )}
          </RowGroup>

          {(hasInviteUrl || isHost) && (
            <RowGroup label="Room">
              {hasInviteUrl && (
                <Row
                  icon={copied === 'invite' ? Check : UserPlus}
                  label={copied === 'invite' ? 'Link copied' : 'Copy invite link'}
                  onClick={() => {
                    onCopyInvite();
                    setCopied('invite');
                  }}
                  data-testid="call-copy-invite"
                />
              )}
              {isHost && (
                <Row
                  icon={Lock}
                  label="Lock room"
                  on={roomLocked}
                  disabled={!connected}
                  onClick={onToggleLock}
                  data-testid="room-lock-toggle"
                />
              )}
            </RowGroup>
          )}

          {isHost && (
            <RowGroup label="Move everyone to">
              <Row
                icon={BookOpen}
                label="Move to Study"
                disabled={!connected}
                onClick={() => {
                  setOptionsOpen(false);
                  onSwitchMode('study');
                }}
                data-testid="call-switch-study"
              />
              <Row
                icon={Clapperboard}
                label="Move to Hangout"
                disabled={!connected}
                onClick={() => {
                  setOptionsOpen(false);
                  onSwitchMode('hangout');
                }}
                data-testid="call-switch-hangout"
              />
            </RowGroup>
          )}
        </Sheet>
      )}

      <nav
        aria-label="Call controls"
        className={`dock call-dock${controlsHidden && !optionsOpen ? ' call-controls-hidden' : ''}`}
        onFocusCapture={onControlsFocus}
        onBlurCapture={() => setFocusInsideControls(false)}
        data-testid="call-glass-controls"
      >
        <IconButton
          icon={effectiveMuted ? MicOff : Mic}
          size="lg"
          tone={effectiveMuted ? 'off' : 'plain'}
          label={effectiveMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={!effectiveMuted}
          onClick={onToggleMic}
          data-testid="call-mic-button"
        />
        <IconButton
          icon={faceCameraActive ? Video : VideoOff}
          size="lg"
          tone={faceCameraActive ? 'plain' : 'off'}
          label={faceCameraActive ? 'Turn camera off' : 'Turn camera on'}
          aria-pressed={faceCameraActive}
          disabled={faceCameraBusy || audioOnly}
          onClick={onToggleCamera}
          data-testid="call-camera-button"
        />
        {canFlipCamera && (
          <IconButton
            icon={SwitchCamera}
            size="lg"
            label="Flip camera"
            disabled={!faceCameraActive}
            onClick={onFlipCamera}
            data-testid="call-flip-camera-button"
          />
        )}
        {canShareScreen && (
          <IconButton
            icon={screenStream ? MonitorX : MonitorUp}
            size="lg"
            tone={screenStream ? 'on' : 'plain'}
            label={screenStream ? 'Stop sharing' : 'Share screen'}
            disabled={!screenStream && (Boolean(presenter) || !connected)}
            onClick={() => (screenStream ? stopScreenShare(true) : void startScreenShare())}
            data-testid="call-screen-share-button"
          />
        )}
        <IconButton
          icon={Settings}
          size="lg"
          label="Call options"
          aria-haspopup="dialog"
          aria-expanded={optionsOpen}
          buttonRef={optionsButton}
          onClick={() => setOptionsOpen((v) => !v)}
          data-testid="call-more-button"
        />
        <IconButton
          icon={PhoneOff}
          size="lg"
          tone="danger"
          label="End call"
          onClick={onLeaveRoom}
          data-testid="call-end-button"
        />
      </nav>
    </section>
  );
}

export default VideoCallWorkspace;
