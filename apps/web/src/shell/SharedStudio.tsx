import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  Archive,
  Check,
  ClipboardList,
  Copy,
  Ellipsis,
  FileDown,
  Hand,
  Info,
  Keyboard,
  Layers,
  Lock,
  LockOpen,
  LogOut,
  MessageCircle,
  Mic,
  MicOff,
  MonitorUp,
  MonitorX,
  Plus,
  ScanLine,
  Smartphone,
  Timer,
  UserPlus,
  UserX,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  Waypoints,
  X,
} from 'lucide-react';
import type { InkTool } from '@platform-lounge/ink';
import {
  computeTimerRemainingMs,
  formatTimerDisplay,
  type PeerInfo,
  type RoomMode,
  type StudyTimerState,
} from '@platform-lounge/protocol';
import { LiveDeskPanel } from '../desk-camera/LiveDeskPanel';
import { receiveDraft, type DraftState } from '../deck/draftTray';
import { OwnerCompanionPanel, type ActiveCompanionHandle } from '../room/OwnerCompanionPanel';
import { RelayStatus } from '../room/RelayStatus';
import { RoomMediaPanel } from '../room/RoomMediaPanel';
import { RouteBadge } from '../room/RouteBadge';
import { StudyTimer } from '../room/StudyTimer';
import type { useStudyRoomRtc } from '../room/useStudyRoomRtc';
import type { useStudyScreenShare } from '../room/useStudyScreenShare';
import type { ConnectionState } from '../signaling/client';
import { Filmstrip } from '../video/Filmstrip';
import { StudyScreenStage } from '../video/StudyScreenStage';
import { StudyVideoStrip } from '../video/StudyVideoStrip';
import { Avatar, IconButton, Row, RowGroup, SelectRow, Sheet, Slider } from '../ui/kit';
import type { RoomUiAction, RoomUiState } from './roomUiReducer';

const HangoutWorkspace = lazy(() =>
  import('../hangout/HangoutWorkspace').then((m) => ({ default: m.HangoutWorkspace }))
);

function ClockPill({ timer }: { timer: StudyTimerState }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (timer.status !== 'running') return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [timer.status]);
  return (
    <span className="tabular-mono">
      {formatTimerDisplay(computeTimerRemainingMs(timer, now))}
    </span>
  );
}

export interface SharedStudioProps {
  readonly mode: 'study' | 'hangout';
  readonly roomCode: string;
  readonly peerId: string;
  readonly isHost: boolean;
  readonly sessionToken: string;
  readonly hasInviteUrl: boolean;
  readonly connectionState: ConnectionState;
  readonly peers: readonly PeerInfo[];
  readonly presenter: string | null;
  readonly roomLocked: boolean;
  readonly policy: 'auto' | 'direct-only';
  readonly copyStatus: 'idle' | 'copied' | 'denied';
  readonly codeCopyStatus: 'idle' | 'copied' | 'denied';
  readonly copyReportStatus: string;
  readonly rtc: ReturnType<typeof useStudyRoomRtc>;
  readonly studyScreen: ReturnType<typeof useStudyScreenShare>;
  readonly speakingByPeer: Readonly<Record<string, boolean>>;
  readonly activeCompanion: ActiveCompanionHandle | null;
  readonly drafts: DraftState;
  readonly onDraftsChange: (update: (prev: DraftState) => DraftState) => void;
  readonly canvasTool: InkTool;
  readonly onCanvasToolChange: (tool: InkTool) => void;
  readonly vaultForbiddenTokens: readonly string[];
  readonly peerVolumes: Readonly<Record<string, number>>;
  readonly peerLocalMuted: Readonly<Record<string, boolean>>;
  readonly voiceMasterVolume: number;
  readonly onVoiceMasterVolumeChange: (v: number) => void;
  readonly onPeerVolumeChange: (peerId: string, volume: number) => void;
  readonly onPeerLocalMuteToggle: (peerId: string) => void;
  readonly uiState: RoomUiState;
  readonly dispatchUi: (action: RoomUiAction) => void;
  readonly onSwitchMode: (mode: RoomMode) => void;
  readonly onToggleLock: () => void;
  readonly onSetRelayPolicy: (policy: 'auto' | 'direct-only') => void;
  readonly onKickPeer: (targetPeerId: string) => void;
  readonly onCopyInvite: () => void;
  readonly onCopyCode: () => void;
  readonly onCopyPilotReport: () => void;
  readonly onRevokeCompanion: (pairGen: number) => void;
  readonly onClaimStage: (active: boolean) => boolean;
  readonly onLeaveRoom: () => void;
}

/**
 * Bounded 100dvh SharedStudio layout hosting StudyScene OR HangoutScene with a single
 * UtilityBar, persistent Filmstrip (stable DOM across Study <-> Hangout switches),
 * exclusive stage/inspector panels, and a single-row StudioDock.
 */
export function SharedStudio({
  mode,
  roomCode,
  peerId,
  isHost,
  sessionToken,
  hasInviteUrl,
  connectionState,
  peers,
  presenter,
  roomLocked,
  policy,
  copyStatus,
  codeCopyStatus,
  copyReportStatus,
  rtc,
  studyScreen,
  speakingByPeer,
  activeCompanion,
  drafts,
  onDraftsChange,
  canvasTool,
  onCanvasToolChange,
  vaultForbiddenTokens,
  peerVolumes,
  peerLocalMuted,
  voiceMasterVolume,
  onVoiceMasterVolumeChange,
  onPeerVolumeChange,
  onPeerLocalMuteToggle,
  uiState,
  dispatchUi,
  onSwitchMode,
  onToggleLock,
  onSetRelayPolicy,
  onKickPeer,
  onCopyInvite,
  onCopyCode,
  onCopyPilotReport,
  onRevokeCompanion,
  onClaimStage,
  onLeaveRoom,
}: SharedStudioProps) {
  const [saveVaultSignal, setSaveVaultSignal] = useState(0);
  const [openPdfSignal, setOpenPdfSignal] = useState(0);
  const [openFilePickerSignal, setOpenFilePickerSignal] = useState(0);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const timerButton = useRef<HTMLButtonElement>(null);

  const fromMenu = (action: () => void) => () => {
    setMoreMenuOpen(false);
    action();
  };

  const connected = connectionState === 'connected';
  const effectiveMuted = rtc.isMuted && !rtc.pushToTalkActive;
  const hasDeckPages = rtc.deck.some((p) => p.image !== null);
  const liveDeskActive = Boolean(rtc.liveDesk || rtc.remoteLiveDesk);

  // Keep Study stage synchronized with screen share & live desk availability.
  useEffect(() => {
    dispatchUi({ type: 'screen-share-changed', active: studyScreen.isAnyoneSharing });
  }, [dispatchUi, studyScreen.isAnyoneSharing]);

  useEffect(() => {
    dispatchUi({ type: 'live-desk-changed', active: liveDeskActive });
  }, [dispatchUi, liveDeskActive]);


  return (
    <div
      className="studio"
      data-testid="live-room-view"
      data-room-mode={mode}
    >
      <header className="bar" data-testid="studio-utility-bar">
        <div className="bar-left">
          <button
            type="button"
            className="code-pill"
            onClick={onCopyCode}
            aria-label={`Copy room code ${roomCode}`}
            title="Copy room code"
            data-testid="copy-code-button"
          >
            <span className="code-text" data-testid="live-room-code">
              {roomCode}
            </span>
            {codeCopyStatus === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          </button>
          <span
            className={`conn${connected ? ' conn-ok' : ''}`}
            title={connected ? 'Connected' : undefined}
            data-testid="connection-status"
          >
            <span className={connected ? 'sr-only' : undefined}>
              {connected
                ? 'Connected'
                : connectionState === 'reconnecting'
                  ? 'Reconnecting…'
                  : connectionState === 'connecting'
                    ? 'Connecting…'
                    : 'Disconnected'}
            </span>
          </span>
          {roomLocked && (
            <span className="bar-lock" title="Room is locked" data-testid="room-locked-badge">
              <Lock aria-hidden="true" />
              <span className="sr-only">Locked</span>
            </span>
          )}
        </div>

        {isHost ? (
          <div className="segments bar-modes" role="group" aria-label="Room mode">
            <button
              type="button"
              aria-pressed={mode === 'study'}
              disabled={!connected}
              onClick={() => onSwitchMode('study')}
              data-testid="mode-segment-study"
            >
              Study
            </button>
            <button
              type="button"
              aria-pressed={mode === 'hangout'}
              disabled={!connected}
              onClick={() => onSwitchMode('hangout')}
              data-testid="mode-segment-hangout"
            >
              Hangout
            </button>
          </div>
        ) : null}
        <span className={isHost ? 'sr-only' : 'bar-title'} data-testid="room-mode">
          {mode === 'hangout' ? 'Hangout Lounge' : 'Study Room'}
        </span>

        <div className="bar-right">
          {hasInviteUrl && (
            <IconButton
              icon={copyStatus === 'copied' ? Check : UserPlus}
              label={copyStatus === 'copied' ? 'Invite copied' : 'Copy invite'}
              className="bar-wide"
              onClick={onCopyInvite}
              data-testid="live-copy-invite"
            />
          )}
          {isHost && (
            <IconButton
              icon={roomLocked ? Lock : LockOpen}
              label={roomLocked ? 'Unlock room' : 'Lock room'}
              tone={roomLocked ? 'on' : 'plain'}
              className="bar-wide"
              disabled={!connected}
              onClick={onToggleLock}
              data-testid="room-lock-toggle"
            />
          )}
          {mode === 'study' && (
            <>
              <IconButton
                icon={Archive}
                label="Save to Vault"
                className="bar-wide"
                disabled={!hasDeckPages}
                onClick={() => setSaveVaultSignal((n) => n + 1)}
                data-testid="save-deck-vault-button"
              />
              <IconButton
                icon={FileDown}
                label="Export PDF"
                className="bar-wide"
                disabled={!hasDeckPages}
                onClick={() => setOpenPdfSignal((n) => n + 1)}
                data-testid="utility-export-pdf-button"
              />
              <button
                type="button"
                ref={timerButton}
                className={`timer-pill${rtc.studyTimer.status === 'running' ? ' timer-pill-live' : ''}`}
                aria-label="Focus timer"
                title="Focus timer"
                aria-expanded={uiState.timerPopoverOpen}
                onClick={() => dispatchUi({ type: 'toggle-timer-popover' })}
                data-testid="toggle-timer-button"
              >
                <Timer aria-hidden="true" />
                <ClockPill timer={rtc.studyTimer} />
              </button>
            </>
          )}
          <IconButton
            icon={Ellipsis}
            label="More room actions"
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            buttonRef={moreButton}
            onClick={() => setMoreMenuOpen((v) => !v)}
            data-testid="utility-more-button"
          />
        </div>
      </header>

      {uiState.timerPopoverOpen && mode === 'study' && (
        <Sheet
          title="Focus timer"
          anchor={timerButton}
          onClose={() => dispatchUi({ type: 'toggle-timer-popover', open: false })}
        >
          <StudyTimer
            isHost={isHost}
            timer={rtc.studyTimer}
            onSelectPreset={rtc.selectTimerPreset}
            onStart={rtc.startStudyTimer}
            onPause={rtc.pauseStudyTimer}
            onReset={rtc.resetStudyTimer}
          />
        </Sheet>
      )}

      {moreMenuOpen && (
        <Sheet title="Room" anchor={moreButton} onClose={() => setMoreMenuOpen(false)}>
          <div role="menu" className="menu" data-testid="utility-more-menu">
            <RowGroup>
              {hasInviteUrl && (
                <Row
                  role="menuitem"
                  icon={UserPlus}
                  label="Copy invite link"
                  onClick={fromMenu(onCopyInvite)}
                />
              )}
              {isHost && (
                <Row
                  role="menuitem"
                  icon={roomLocked ? LockOpen : Lock}
                  label={roomLocked ? 'Unlock room' : 'Lock room'}
                  disabled={!connected}
                  onClick={fromMenu(onToggleLock)}
                />
              )}
              {isHost && (
                <Row
                  role="menuitem"
                  icon={Video}
                  label="Switch to PrivateTime"
                  disabled={!connected}
                  onClick={fromMenu(() => onSwitchMode('call'))}
                  data-testid="switch-to-call-button"
                />
              )}
              {mode === 'study' && (
                <>
                  <Row
                    role="menuitem"
                    icon={Archive}
                    label="Save to Vault"
                    disabled={!hasDeckPages}
                    onClick={fromMenu(() => setSaveVaultSignal((n) => n + 1))}
                  />
                  <Row
                    role="menuitem"
                    icon={FileDown}
                    label="Export PDF"
                    disabled={!hasDeckPages}
                    onClick={fromMenu(() => setOpenPdfSignal((n) => n + 1))}
                  />
                </>
              )}
              <Row
                role="menuitem"
                icon={Keyboard}
                className="needs-keyboard"
                label="Keyboard shortcuts"
                onClick={fromMenu(() => dispatchUi({ type: 'set-overlay', overlay: 'shortcuts' }))}
              />
            </RowGroup>
          </div>
        </Sheet>
      )}

      {/* Persistent Filmstrip — stays at the exact same React position across Study <-> Hangout */}
      <div className="studio-strip">
        <Filmstrip mode={mode}>
          <StudyVideoStrip
            hangout={mode === 'hangout'}
            activePeerId={peerId}
            peers={peers}
            localFaceStream={rtc.localFaceStream}
            faceCameraActive={rtc.faceCameraActive}
            faceCameraError={rtc.faceCameraError}
            selfMirrored={rtc.selfMirrored}
            canFlipCamera={rtc.canFlipCamera}
            videoInputDevices={rtc.videoInputDevices}
            selectedCameraId={rtc.selectedCameraId}
            remoteFaceStreams={rtc.remoteFaceStreams}
            remoteFaceActive={rtc.remoteFaceActive}
            remoteMicMuted={rtc.remoteMicMuted}
            localMuted={effectiveMuted}
            speakingByPeer={speakingByPeer}
            raisedHands={rtc.raisedHands}
            routes={rtc.routes}
            peerVolumes={peerVolumes}
            peerLocalMuted={peerLocalMuted}
            inviteCopied={copyStatus === 'copied'}
            onInvite={hasInviteUrl ? onCopyInvite : undefined}
            onToggleCamera={() => void rtc.toggleFaceCamera()}
            onFlipCamera={() => void rtc.flipCamera()}
            onToggleMirror={rtc.toggleSelfMirror}
            onSelectCamera={(id) => void rtc.selectVideoInput(id)}
            onPeerVolumeChange={onPeerVolumeChange}
            onPeerLocalMuteToggle={onPeerLocalMuteToggle}
          />
        </Filmstrip>
      </div>

      {/* Main Stage Area: Exclusively StudyScene OR HangoutScene */}
      <main className="studio-main">
        {mode === 'study' ? (
          <div
            className={`study${uiState.studyInspector ? ' study-with-panel' : ''}`}
            data-testid="study-scene"
          >
            <section className="study-column">
              <div className="stage-bar">
                <div className="segments" role="tablist" aria-label="Study stage">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={uiState.studyStage === 'deck'}
                    onClick={() =>
                      dispatchUi({
                        type: 'select-study-stage',
                        stage: 'deck',
                        screenAvailable: studyScreen.isAnyoneSharing,
                      })
                    }
                    data-testid="study-stage-tab-deck"
                  >
                    <Layers aria-hidden="true" />
                    {rtc.deck.length > 0 ? `Deck (${rtc.deck.length})` : 'Deck'}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={uiState.studyStage === 'screen'}
                    disabled={!studyScreen.isAnyoneSharing}
                    onClick={() =>
                      dispatchUi({
                        type: 'select-study-stage',
                        stage: 'screen',
                        screenAvailable: studyScreen.isAnyoneSharing,
                      })
                    }
                    data-testid="study-stage-tab-screen"
                  >
                    <MonitorUp aria-hidden="true" />
                    Screen
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={uiState.studyStage === 'live-desk'}
                    onClick={() =>
                      dispatchUi({
                        type: 'select-study-stage',
                        stage: 'live-desk',
                        screenAvailable: studyScreen.isAnyoneSharing,
                      })
                    }
                    data-testid="study-stage-tab-livedesk"
                  >
                    <ScanLine aria-hidden="true" />
                    Live desk
                  </button>
                </div>
                <IconButton
                  icon={Plus}
                  label="Add page"
                  onClick={() => {
                    dispatchUi({
                      type: 'select-study-stage',
                      stage: 'deck',
                      screenAvailable: studyScreen.isAnyoneSharing,
                    });
                    setOpenFilePickerSignal((n) => n + 1);
                  }}
                  data-testid="stage-add-page-button"
                />
              </div>

              {studyScreen.error && (
                <p role="status" className="study-inline-banner study-inline-error">
                  {studyScreen.error}
                </p>
              )}

              {/* Exclusive StudyStage: renders EXACTLY ONE of Deck, SharedScreen, or LiveDesk */}
              <div className="stage">
                {uiState.studyStage === 'screen' && studyScreen.isAnyoneSharing ? (
                  <StudyScreenStage
                    presenterName={peers.find((p) => p.peerId === presenter)?.nickname ?? 'Classmate'}
                    isLocalPresenter={presenter === peerId}
                    stream={studyScreen.activeStream}
                    tabAudioStream={studyScreen.remoteTabAudioStream}
                    contentHint={studyScreen.contentHint}
                    onContentHintChange={studyScreen.setContentHint}
                    onStopSharing={() => studyScreen.stopScreenShare(true)}
                    hasDeckPages={rtc.deck.length > 0}
                    activeTab="screen"
                    onTabChange={(tab) =>
                      dispatchUi({
                        type: 'select-study-stage',
                        stage: tab === 'deck' ? 'deck' : 'screen',
                        screenAvailable: studyScreen.isAnyoneSharing,
                      })
                    }
                  />
                ) : uiState.studyStage === 'live-desk' ? (
                  <LiveDeskPanel
                    live={rtc.liveDesk}
                    notice={rtc.liveNotice}
                    remote={rtc.remoteLiveDesk}
                    remoteStream={rtc.remoteLiveStream}
                    canStart={connected && rtc.hasOpenDataChannel}
                    onStart={rtc.startLiveDesk}
                    onStop={rtc.stopLiveDesk}
                  />
                ) : (
                  <RoomMediaPanel
                    activePeerId={peerId}
                    isHost={isHost}
                    peers={peers}
                    hasOpenDataChannel={rtc.hasOpenDataChannel}
                    outboundTransfers={rtc.outboundTransfers}
                    transferError={rtc.transferError}
                    deck={rtc.deck}
                    viewedPageId={rtc.viewedPageId}
                    presenterPageId={rtc.presenterPageId}
                    onPublishPages={rtc.publishPages}
                    onSelectPage={rtc.selectPage}
                    onMovePage={rtc.movePage}
                    onRemovePage={rtc.removePage}
                    onCloseDeck={rtc.closeDeck}
                    onRequestMissingPage={rtc.requestMissingPage}
                    onRetryTransfer={(key, targetId) => void rtc.retryTransfer(key, targetId)}
                    drafts={drafts}
                    onDraftsChange={onDraftsChange}
                    activeSharedPage={rtc.activeSharedPage}
                    inkStrokes={rtc.inkStrokes}
                    remotePointers={rtc.remotePointers}
                    blindRound={rtc.blindRound}
                    blindLocalDraft={rtc.blindLocalDraft}
                    isInkLocked={rtc.isInkLocked}
                    pageSummary={rtc.pageSummary}
                    canvasTool={canvasTool}
                    onCanvasToolChange={onCanvasToolChange}
                    vaultForbiddenTokens={vaultForbiddenTokens}
                    onCommitStroke={rtc.commitLocalStroke}
                    onUndoStroke={rtc.undoLocalStroke}
                    onPointerMove={rtc.sendLocalPointer}
                    onPointerClear={rtc.clearLocalPointer}
                    onStartBlindRound={rtc.startBlindRound}
                    onUpdateBlindLocalDraft={rtc.updateBlindLocalDraft}
                    onLockBlindStatus={rtc.lockBlindStatus}
                    onRevealBlindRound={rtc.revealBlindRound}
                    onEndBlindRound={rtc.endBlindRound}
                    onUpdatePageSummary={rtc.updatePageSummary}
                    saveVaultSignal={saveVaultSignal}
                    openPdfSignal={openPdfSignal}
                    openFilePickerSignal={openFilePickerSignal}
                  />
                )}
              </div>
            </section>

            {/* Exclusive StudyInspector: Phone | People | Info — exactly ONE mounted tabpanel */}
            {uiState.studyInspector && (
              <button
                type="button"
                className="panel-scrim"
                aria-label="Close panel"
                tabIndex={-1}
                onClick={() => dispatchUi({ type: 'select-study-inspector', tab: null })}
              />
            )}
            {uiState.studyInspector && (
              <aside
                className="panel"
                aria-label="Study inspector"
                data-testid="room-side-rail"
              >
                <div className="panel-head">
                  <div className="segments" role="tablist" aria-label="Inspector tabs">
                    <button
                      type="button"
                      role="tab"
                      id="inspector-tab-phone"
                      aria-selected={uiState.studyInspector === 'phone'}
                      aria-controls="inspector-panel-phone"
                      onClick={() => dispatchUi({ type: 'select-study-inspector', tab: 'phone' })}
                      data-testid="inspector-tab-phone"
                    >
                      <Smartphone aria-hidden="true" />
                      Phone
                    </button>
                    <button
                      type="button"
                      role="tab"
                      id="inspector-tab-people"
                      aria-selected={uiState.studyInspector === 'people'}
                      aria-controls="inspector-panel-people"
                      onClick={() => dispatchUi({ type: 'select-study-inspector', tab: 'people' })}
                      data-testid="inspector-tab-people"
                    >
                      <Users aria-hidden="true" />
                      People
                    </button>
                    <button
                      type="button"
                      role="tab"
                      id="inspector-tab-info"
                      aria-selected={uiState.studyInspector === 'info'}
                      aria-controls="inspector-panel-info"
                      onClick={() => dispatchUi({ type: 'select-study-inspector', tab: 'info' })}
                      data-testid="inspector-tab-info"
                    >
                      <Info aria-hidden="true" />
                      Info
                    </button>
                  </div>
                  <IconButton
                    icon={X}
                    size="sm"
                    label="Close inspector"
                    onClick={() => dispatchUi({ type: 'select-study-inspector', tab: null })}
                  />
                </div>

                <div className="panel-body">
                  {uiState.studyInspector === 'phone' && (
                    <div
                      id="inspector-panel-phone"
                      role="tabpanel"
                      aria-labelledby="inspector-tab-phone"
                    >
                      <OwnerCompanionPanel
                        roomCode={roomCode}
                        sessionToken={sessionToken}
                        activeCompanion={activeCompanion}
                        activeSharedPage={rtc.activeSharedPage}
                        inkStrokes={rtc.inkStrokes}
                        inkLocked={rtc.isInkLocked}
                        onRevokeCompanion={onRevokeCompanion}
                        onDraftReceived={(draft) => onDraftsChange((prev) => receiveDraft(prev, draft))}
                        liveSource={rtc.liveDesk?.source ?? null}
                        canGoLive={connected && rtc.hasOpenDataChannel}
                        onStartLiveDesk={rtc.startLiveDesk}
                        onStopLiveDesk={rtc.stopLiveDesk}
                        onLiveDeskRotation={rtc.setLiveDeskRotation}
                        onRelayCompanionStroke={rtc.relayCompanionStroke}
                        onRelayCompanionUndo={rtc.relayCompanionUndo}
                        onRelayCompanionPointer={rtc.relayCompanionPointer}
                      />
                    </div>
                  )}

                  {uiState.studyInspector === 'people' && (
                    <div
                      id="inspector-panel-people"
                      role="tabpanel"
                      aria-labelledby="inspector-tab-people"
                      className="people"
                    >
                      <div className="people-head">
                        <h2>{peers.length} of 4 here</h2>
                        {rtc.roomLocal && (
                          <div data-testid="room-local">
                            <RouteBadge route="likely-local" />
                          </div>
                        )}
                      </div>

                      <ul className="people-list" data-testid="roster-list">
                        {peers.map((peer) => {
                          const isSpeaking = Boolean(speakingByPeer[peer.peerId]);
                          const isRaised = Boolean(rtc.raisedHands[peer.peerId]);
                          const isSelf = peer.peerId === peerId;
                          const vol = peerVolumes[peer.peerId] ?? 1;
                          const localMuted = Boolean(peerLocalMuted[peer.peerId]);
                          const state = rtc.peerStates[peer.peerId] ?? 'connecting';
                          return (
                            <li
                              key={peer.peerId}
                              className="person"
                              data-testid={`roster-peer-${peer.role}`}
                              data-peer-id={peer.peerId}
                            >
                              <div
                                className="person-link"
                                {...(isSelf ? {} : { 'data-testid': 'friend-link', 'data-state': state })}
                              >
                              <div className="person-top">
                                <Avatar name={peer.nickname} speaking={isSpeaking} />
                                <div className="person-text">
                                  <span className="person-name">
                                    {peer.nickname}
                                    {isSelf && ' (You)'}
                                  </span>
                                  <span className="person-meta">
                                    {peer.role === 'host' ? 'Host' : 'Participant'}
                                    {!isSelf && (
                                      <span>
                                        {' · '}
                                        <span className="person-state">{state}</span>
                                        {state === 'connected' && (
                                            <RouteBadge route={rtc.routes[peer.peerId]} />
                                        )}
                                      </span>
                                    )}
                                  </span>
                                </div>
                                {isSpeaking && (
                                  <span className="sr-only" data-testid="speaking-badge">
                                    Speaking
                                  </span>
                                )}
                                {isRaised && (
                                  <span
                                    className="person-hand"
                                    title="Hand raised"
                                    data-testid="raised-hand-badge"
                                  >
                                    <Hand aria-hidden="true" />
                                    <span className="sr-only">Hand raised</span>
                                  </span>
                                )}
                                {isHost && !isSelf && (
                                  <IconButton
                                    icon={UserX}
                                    size="sm"
                                    label={`Remove ${peer.nickname}`}
                                    disabled={!connected}
                                    onClick={() => onKickPeer(peer.peerId)}
                                    data-testid="kick-peer-button"
                                  />
                                )}
                              </div>

                              {!isSelf && (
                                <>
                                  <RelayStatus
                                    state={state}
                                    route={rtc.routes[peer.peerId]}
                                    notice={rtc.relayNotices[peer.peerId] ?? null}
                                    onRetryDirect={() => rtc.retryDirect(peer.peerId)}
                                  />
                                  <div
                                    className="person-audio"
                                    data-testid={`peer-audio-control-${peer.peerId}`}
                                  >
                                    <IconButton
                                      icon={localMuted ? VolumeX : Volume2}
                                      size="sm"
                                      tone={localMuted ? 'off' : 'plain'}
                                      label={localMuted ? 'Unmute local' : 'Mute local'}
                                      aria-pressed={localMuted}
                                      onClick={() => onPeerLocalMuteToggle(peer.peerId)}
                                      data-testid="peer-local-mute"
                                    />
                                    <Slider
                                      label={`Volume for ${peer.nickname}`}
                                      value={localMuted ? 0 : vol}
                                      onChange={(v) => onPeerVolumeChange(peer.peerId, v)}
                                      testId="peer-volume-slider"
                                    />
                                  </div>
                                </>
                              )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>

                      <RowGroup label="Room">
                        {hasInviteUrl && (
                          <Row
                            icon={copyStatus === 'copied' ? Check : UserPlus}
                            label={copyStatus === 'copied' ? 'Link copied' : 'Invite someone'}
                            onClick={onCopyInvite}
                          />
                        )}
                        {rtc.micGranted && rtc.audioInputDevices.length > 0 && (
                          <SelectRow
                            icon={Mic}
                            label="Microphone input"
                            value={rtc.selectedMicId}
                            options={rtc.audioInputDevices.map((d) => ({
                              value: d.deviceId,
                              label: d.label,
                            }))}
                            onChange={(id) => void rtc.selectAudioInput(id)}
                            testId="mic-device-select"
                          />
                        )}
                      </RowGroup>
                    </div>
                  )}

                  {uiState.studyInspector === 'info' && (
                    <div
                      id="inspector-panel-info"
                      role="tabpanel"
                      aria-labelledby="inspector-tab-info"
                      data-testid="room-info-panel"
                    >
                      <RowGroup label="Connection">
                        {isHost ? (
                          <SelectRow
                            icon={Waypoints}
                            label="Relay policy"
                            value={policy}
                            disabled={!connected}
                            options={[
                              { value: 'auto', label: 'Auto (Recommended)' },
                              { value: 'direct-only', label: 'Direct only (Zero relay)' },
                            ]}
                            onChange={(v) => onSetRelayPolicy(v === 'direct-only' ? 'direct-only' : 'auto')}
                            testId="relay-policy"
                          />
                        ) : (
                          <div className="row">
                            <Waypoints aria-hidden="true" />
                            <span className="row-label">Relay policy</span>
                            <span className="row-value" data-testid="active-policy">
                              {policy === 'auto' ? 'Auto' : 'Direct only'}
                            </span>
                          </div>
                        )}
                        {isHost && (
                          <span className="sr-only" data-testid="active-policy">
                            {policy === 'auto' ? 'Auto' : 'Direct only'}
                          </span>
                        )}
                      </RowGroup>
                      <p className="row-note">
                        Auto uses a relay only when two people cannot connect directly. Direct only
                        never uses one.
                      </p>
                      <RowGroup label="Support">
                        <Row
                          icon={ClipboardList}
                          label="Copy pilot debug report"
                          onClick={onCopyPilotReport}
                          data-testid="copy-pilot-report-button"
                        />
                        <Row
                          icon={Keyboard}
                          className="needs-keyboard"
                          label="Keyboard shortcuts"
                          onClick={() => dispatchUi({ type: 'set-overlay', overlay: 'shortcuts' })}
                          data-testid="open-shortcuts-button"
                        />
                      </RowGroup>
                      {copyReportStatus && (
                        <p role="status" className="row-note">
                          {copyReportStatus}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        ) : (
          <Suspense fallback={<p className="muted-text">Loading Hangout…</p>}>
            <HangoutWorkspace
              me={peerId}
              isHost={isHost}
              peers={peers}
              links={rtc.links}
              states={rtc.peerStates}
              presenter={presenter}
              speakingByPeer={speakingByPeer}
              voiceMasterVolume={voiceMasterVolume}
              onVoiceMasterVolumeChange={onVoiceMasterVolumeChange}
              activeTab={uiState.hangoutTab}
              drawerOpen={uiState.hangoutDrawerOpen}
              onCloseDrawer={() => dispatchUi({ type: 'toggle-hangout-drawer', open: false })}
              onSelectTab={(tab) => dispatchUi({ type: 'select-hangout-tab', tab })}
              claim={onClaimStage}
              connected={connected}
            />
          </Suspense>
        )}
      </main>

      <nav className="dock" aria-label="Room controls" data-testid="room-control-dock">
        <IconButton
          icon={effectiveMuted ? MicOff : Mic}
          size="lg"
          tone={rtc.pushToTalkActive ? 'on' : effectiveMuted ? 'off' : 'plain'}
          label={rtc.pushToTalkActive ? 'Push to talk is live' : rtc.isMuted ? 'Unmute' : 'Mute'}
          aria-pressed={!effectiveMuted}
          onClick={() => void rtc.toggleMic()}
          data-testid="mic-toggle-button"
        />
        {rtc.pushToTalkActive && (
          <span className="sr-only" data-testid="ptt-active-badge">
            PTT
          </span>
        )}
        <IconButton
          icon={rtc.faceCameraActive ? Video : VideoOff}
          size="lg"
          tone={rtc.faceCameraActive ? 'plain' : 'off'}
          label={rtc.faceCameraActive ? 'Camera off' : 'Camera'}
          aria-pressed={rtc.faceCameraActive}
          disabled={rtc.faceCameraBusy}
          onClick={() => void rtc.toggleFaceCamera()}
          data-testid="dock-camera-button"
        />
        <IconButton
          icon={Hand}
          size="lg"
          tone={rtc.isHandRaised ? 'on' : 'plain'}
          label={rtc.isHandRaised ? 'Lower hand' : 'Raise hand'}
          aria-pressed={rtc.isHandRaised}
          onClick={rtc.toggleRaiseHand}
          data-testid="raise-hand-button"
        />

        {mode === 'study' && (
          <>
            {(studyScreen.supported || studyScreen.isLocalSharing) && (
              <IconButton
                icon={studyScreen.isLocalSharing ? MonitorX : MonitorUp}
                size="lg"
                tone={studyScreen.isLocalSharing ? 'on' : 'plain'}
                label={studyScreen.isLocalSharing ? 'Stop sharing screen' : 'Share screen'}
                disabled={
                  !studyScreen.isLocalSharing && (Boolean(presenter) || studyScreen.busy || !connected)
                }
                onClick={() => {
                  if (studyScreen.isLocalSharing) {
                    studyScreen.stopScreenShare(true);
                  } else {
                    void studyScreen.startScreenShare();
                  }
                }}
                data-testid="study-screen-share-button"
              />
            )}
            <IconButton
              icon={Smartphone}
              size="lg"
              className="dock-wide"
              label="Use my phone as a camera"
              onClick={() => dispatchUi({ type: 'select-study-inspector', tab: 'phone' })}
              data-testid="dock-phone-button"
            />
            <IconButton
              icon={Users}
              size="lg"
              tone={uiState.studyInspector !== null ? 'on' : 'plain'}
              badge={peers.length}
              label={uiState.studyInspector !== null ? 'Hide panel' : `People and room info (${peers.length})`}
              aria-expanded={uiState.studyInspector !== null}
              onClick={() => dispatchUi({ type: 'toggle-study-inspector', fallback: 'people' })}
              data-testid="toggle-side-rail"
            />
          </>
        )}

        {mode === 'hangout' && (
          <IconButton
            icon={MessageCircle}
            size="lg"
            tone={uiState.hangoutDrawerOpen ? 'on' : 'plain'}
            label={uiState.hangoutDrawerOpen ? 'Hide chat' : 'Chat'}
            aria-expanded={uiState.hangoutDrawerOpen}
            onClick={() => dispatchUi({ type: 'toggle-hangout-drawer' })}
            data-testid="toggle-hangout-drawer"
          />
        )}

        <IconButton
          icon={LogOut}
          size="lg"
          tone="danger"
          label="Leave"
          onClick={onLeaveRoom}
          data-testid="leave-room-button"
        />
      </nav>
    </div>
  );
}
