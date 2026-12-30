import { ModeIcon } from '../profile/Profile';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  SquadStore,
  reactions,
  type PeerInfo,
  type RoomMode,
  type SocialKind,
} from '@platform-lounge/protocol';
import { watchScreen, type Route, type StudyPeerConnection } from '@platform-lounge/rtc';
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
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragPosRef = useRef<{ x: number; y: number } | null>(null);
  const dragOffsetRef = useRef<{ dx: number; dy: number; width: number; height: number } | null>(
    null
  );

  const cyclePipCorner = useCallback(() => {
    const order: readonly PipCorner[] = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
    setPipCorner((prev) => order[(order.indexOf(prev) + 1) % order.length]!);
  }, []);

  useEffect(() => {
    if (!optionsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOptionsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [optionsOpen]);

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
        onFocusCapture={() => {
          setFocusInsideControls(true);
          markActivity();
        }}
        onBlurCapture={() => setFocusInsideControls(false)}
        data-testid="call-glass-header"
      >
        <div className="call-status-pill">
          <button
            type="button"
            className="call-pill-btn"
            aria-label="Copy room code"
            onClick={() => void navigator.clipboard?.writeText(roomCode).catch(() => undefined)}
            data-testid="copy-code-button"
          >
            <span className="room-code" data-testid="live-room-code">{roomCode}</span>
          </button>
          <span className="call-duration-pill" data-testid="call-duration">
            {formatCallDuration(elapsedMs)}
          </span>
          {roomLocked && <span className="badge badge-warning" data-testid="room-locked-badge">Locked</span>}
          {audioOnly && (
            <span className="badge badge-neutral" data-testid="call-audio-only-badge">
              Audio-only
            </span>
          )}
        </div>
      </header>

      {/* Screen share stage if active */}
      {presenter && featuredRemoteScreen && (
        <div className="call-screen-banner" data-testid="call-screen-stage">
          <span className="badge badge-live" style={{ marginBottom: '0.4rem' }}>
            SHARING SCREEN
          </span>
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
                <>
                  <span style={{ fontSize: '0.78rem', fontWeight: 600 }}>You</span>
                  <button
                    type="button"
                    className="tile-ctrl-btn"
                    onClick={() => setPipMinimized(false)}
                    data-testid="call-pip-minimize"
                  >
                    Expand
                  </button>
                </>
              ) : (
                <div>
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
                  />
                  <div className="call-pip-actions">
                    <button
                      type="button"
                      className="tile-ctrl-btn"
                      onClick={cyclePipCorner}
                      aria-label="Move self-view"
                      data-testid="call-pip-move"
                    >
                      Move
                    </button>
                    <button
                      type="button"
                      className="tile-ctrl-btn"
                      onClick={() => setPipMinimized(true)}
                      data-testid="call-pip-minimize"
                    >
                      Minimize
                    </button>
                  </div>
                </div>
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
                onVolumeChange={!isSelf ? (vol) => onPeerVolumeChange(peer.peerId, vol) : undefined}
                onToggleLocalMute={!isSelf ? () => onPeerLocalMuteToggle(peer.peerId) : undefined}
              />
            );
          })}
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
        <div
          className="feedback feedback-error call-inline-error"
          role="alert"
        >
          {faceCameraError || screenNotice}
        </div>
      )}

      {/* Accessible Call Options Popover (filters, devices, reactions, invite, mode switch) */}
      {optionsOpen && (
        <div
          className="call-options-popover"
          role="dialog"
          aria-label="Call options"
          data-testid="call-options-popover"
        >
          <div className="call-popover-header">
            <strong>Call options</strong>
            <button
              type="button"
              className="call-glass-btn"
              onClick={() => setOptionsOpen(false)}
              aria-label="Close call options"
            >
              ×
            </button>
          </div>

          <div className="call-popover-section">
            <span className="call-popover-label">Reactions</span>
            <div className="call-reaction-bar" aria-label="Live reactions">
              {reactions.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="call-reaction-btn"
                  disabled={!connected}
                  onClick={() => sendReaction(emoji)}
                  data-testid={`call-reaction-${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          <div className="call-popover-row">
            <button
              type="button"
              className="call-glass-btn"
              onClick={() => setFitMode((prev) => (prev === 'cover' ? 'contain' : 'cover'))}
              data-testid="call-fit-toggle"
            >
              {fitMode === 'cover' ? 'Fit: Fill' : 'Fit: Contain'}
            </button>
            <button
              type="button"
              className={`call-glass-btn${audioOnly ? ' active' : ''}`}
              aria-pressed={audioOnly}
              onClick={handleToggleAudioOnly}
              data-testid="call-audio-only-toggle"
            >
              {audioOnly ? 'Audio-only: On' : 'Audio-only'}
            </button>
          </div>

          <div className="call-popover-row">
            <select
              className="call-glass-select"
              aria-label="Video filter"
              value={videoFilter}
              onChange={(e) => setVideoFilter(e.target.value as CallVideoFilterId)}
              data-testid="call-filter-select"
            >
              {CALL_VIDEO_FILTERS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  Filter: {preset.label}
                </option>
              ))}
            </select>
            {faceCameraActive && videoInputDevices.length > 0 && (
              <select
                className="call-glass-select"
                aria-label="Camera device"
                value={selectedCameraId}
                onChange={(e) => onSelectCamera(e.target.value)}
                data-testid="call-camera-device-select"
              >
                {videoInputDevices.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="call-popover-row">
            {hasInviteUrl && (
              <button
                type="button"
                className="call-glass-btn"
                onClick={() => {
                  onCopyInvite();
                  setOptionsOpen(false);
                }}
                data-testid="call-copy-invite"
              >
                Copy invite
              </button>
            )}
            {isHost && (
              <>
                <button
                  type="button"
                  className="call-glass-btn"
                  disabled={!connected}
                  onClick={onToggleLock}
                  data-testid="room-lock-toggle"
                >
                  {roomLocked ? 'Unlock room' : 'Lock room'}
                </button>
                <button
                  type="button"
                  className="call-glass-btn"
                  disabled={!connected}
                  onClick={() => {
                    setOptionsOpen(false);
                    onSwitchMode('study');
                  }}
                  data-testid="call-switch-study"
                >
                  StudyLounge
                </button>
                <button
                  type="button"
                  className="call-glass-btn"
                  disabled={!connected}
                  onClick={() => {
                    setOptionsOpen(false);
                    onSwitchMode('hangout');
                  }}
                  data-testid="call-switch-hangout"
                >
                  Hangout
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Single-row floating translucent bottom control capsule */}
      <nav
        aria-label="Call controls"
        className={`call-glass-bottom${controlsHidden && !optionsOpen ? ' call-controls-hidden' : ''}`}
        onFocusCapture={() => {
          setFocusInsideControls(true);
          markActivity();
        }}
        onBlurCapture={() => setFocusInsideControls(false)}
        data-testid="call-glass-controls"
      >
        <button
          type="button"
          className={`call-glass-btn${!effectiveMuted ? ' active' : ''}`}
          aria-label={effectiveMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={!effectiveMuted}
          onClick={onToggleMic}
          data-testid="call-mic-button"
        >
          <ModeIcon path="M9 5a3 3 0 016 0v6a3 3 0 01-6 0z M5 10a7 7 0 0014 0M12 17v5" />
          <span className="call-btn-label">{effectiveMuted ? 'Unmute' : 'Mute'}</span>
        </button>

        <button
          type="button"
          className={`call-glass-btn${faceCameraActive ? ' active' : ''}`}
          aria-label={faceCameraActive ? 'Turn camera off' : 'Turn camera on'}
          aria-pressed={faceCameraActive}
          disabled={faceCameraBusy || audioOnly}
          onClick={onToggleCamera}
          data-testid="call-camera-button"
        >
          <ModeIcon path="M2 6h13v12H2z M15 10l6-3v10l-6-3" />
          <span className="call-btn-label">{faceCameraActive ? 'Cam off' : 'Camera'}</span>
        </button>

        <button
          type="button"
          className="call-glass-btn"
          aria-label="Flip camera"
          disabled={!canFlipCamera || !faceCameraActive}
          onClick={onFlipCamera}
          data-testid="call-flip-camera-button"
        >
          <ModeIcon path="M3 10a9 9 0 0116-4l2 3m0-6v6h-6M21 14A9 9 0 015 18l-2-3m0 6v-6h6" />
          <span className="call-btn-label">Flip</span>
        </button>

        {canShareScreen && (
          <button
            type="button"
            className={`call-glass-btn call-share-desktop${screenStream ? ' active' : ''}`}
            disabled={!screenStream && (Boolean(presenter) || !connected)}
            onClick={() => (screenStream ? stopScreenShare(true) : void startScreenShare())}
            data-testid="call-screen-share-button"
          >
            <span className="call-btn-label">{screenStream ? 'Stop share' : 'Share'}</span>
          </button>
        )}

        <button
          type="button"
          className={`call-glass-btn${optionsOpen ? ' active' : ''}`}
          aria-label="Call options"
          aria-expanded={optionsOpen}
          onClick={() => setOptionsOpen((v) => !v)}
          data-testid="call-more-button"
        >
          <span>⋯</span>
          <span className="call-btn-label">More</span>
        </button>

        <button
          type="button"
          className="call-glass-btn call-end-btn"
          aria-label="End call"
          onClick={onLeaveRoom}
          data-testid="call-end-button"
        >
          <ModeIcon path="M2 14q10-10 20 0l-3 4-4-3 1-2q-4-2-8 0l1 2-4 3z" />
          <span className="call-btn-label">End</span>
        </button>
      </nav>
    </section>
  );
}

export default VideoCallWorkspace;
