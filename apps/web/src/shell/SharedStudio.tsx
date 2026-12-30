import { Suspense, lazy, useEffect, useState } from 'react';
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

  const remotePeers = peers.filter((p) => p.peerId !== peerId);

  return (
    <div
      className={`shared-studio mode-${mode}`}
      data-testid="live-room-view"
      data-room-mode={mode}
    >
      {/* Row 1: 48px UtilityBar */}
      <header className="studio-utility-bar" data-testid="studio-utility-bar">
        <div className="utility-left">
          <button
            type="button"
            className="btn btn-secondary btn-compact utility-code-btn"
            onClick={onCopyCode}
            aria-label={`Copy room code ${roomCode}`}
            data-testid="copy-code-button"
          >
            <span className="room-code" data-testid="live-room-code">
              {roomCode}
            </span>
            <span className="utility-code-tag">
              {codeCopyStatus === 'copied' ? 'Copied' : 'Copy'}
            </span>
          </button>

          {hasInviteUrl && (
            <button
              type="button"
              className="btn btn-secondary btn-compact utility-invite-btn"
              onClick={onCopyInvite}
              data-testid="live-copy-invite"
            >
              {copyStatus === 'copied' ? 'Invite copied' : 'Copy invite'}
            </button>
          )}

          <div className="segments mode-segment" role="group" aria-label="Room mode">
            <button
              type="button"
              aria-pressed={mode === 'study'}
              disabled={!isHost || !connected}
              onClick={() => onSwitchMode('study')}
              data-testid="mode-segment-study"
            >
              StudyLounge
            </button>
            <button
              type="button"
              aria-pressed={mode === 'hangout'}
              disabled={!isHost || !connected}
              onClick={() => onSwitchMode('hangout')}
              data-testid="mode-segment-hangout"
            >
              Hangout
            </button>
          </div>
          <span className="sr-only" data-testid="room-mode">
            {mode === 'hangout' ? 'Hangout Lounge' : 'Study Room'}
          </span>
        </div>

        <div className="utility-center">
          <span
            className={`badge ${connected ? 'badge-success' : 'badge-neutral'}`}
            data-testid="connection-status"
          >
            {connected
              ? 'Connected'
              : connectionState === 'reconnecting'
                ? 'Reconnecting…'
                : connectionState === 'connecting'
                  ? 'Connecting…'
                  : 'Disconnected'}
          </span>
          <span className="badge badge-neutral utility-count-badge">
            {peers.length}/4
          </span>
          {roomLocked && (
            <span className="badge badge-warning" data-testid="room-locked-badge">
              Locked
            </span>
          )}
        </div>

        <div className="utility-right">
          {mode === 'study' && (
            <>
              <div className="utility-timer-wrap">
                <button
                  type="button"
                  className={`btn btn-compact ${uiState.timerPopoverOpen ? 'btn-primary' : 'btn-secondary'}`}
                  aria-expanded={uiState.timerPopoverOpen}
                  onClick={() => dispatchUi({ type: 'toggle-timer-popover' })}
                  data-testid="toggle-timer-button"
                >
                  <ClockPill timer={rtc.studyTimer} />
                </button>
                {uiState.timerPopoverOpen && (
                  <div className="utility-popover" role="dialog" aria-label="Study focus timer">
                    <StudyTimer
                      isHost={isHost}
                      timer={rtc.studyTimer}
                      onSelectPreset={rtc.selectTimerPreset}
                      onStart={rtc.startStudyTimer}
                      onPause={rtc.pauseStudyTimer}
                      onReset={rtc.resetStudyTimer}
                    />
                  </div>
                )}
              </div>

              {isHost && (
                <button
                  type="button"
                  className={`btn btn-compact utility-desktop-only ${roomLocked ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={!connected}
                  onClick={onToggleLock}
                  data-testid="room-lock-toggle"
                >
                  {roomLocked ? 'Unlock' : 'Lock'}
                </button>
              )}

              <button
                type="button"
                className="btn btn-secondary btn-compact utility-desktop-only"
                disabled={!hasDeckPages}
                onClick={() => setSaveVaultSignal((n) => n + 1)}
                data-testid="save-deck-vault-button"
              >
                Save to Vault
              </button>

              <button
                type="button"
                className="btn btn-primary btn-compact utility-desktop-only"
                disabled={!hasDeckPages}
                onClick={() => setOpenPdfSignal((n) => n + 1)}
                data-testid="utility-export-pdf-button"
              >
                Export PDF
              </button>
            </>
          )}

          {mode === 'hangout' && isHost && (
            <button
              type="button"
              className={`btn btn-compact utility-desktop-only ${roomLocked ? 'btn-primary' : 'btn-secondary'}`}
              disabled={!connected}
              onClick={onToggleLock}
              data-testid="room-lock-toggle"
            >
              {roomLocked ? 'Unlock' : 'Lock'}
            </button>
          )}

          <div className="utility-more-wrap">
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              aria-label="More room actions"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((v) => !v)}
              data-testid="utility-more-button"
            >
              ⋯
            </button>
            {moreMenuOpen && (
              <div className="utility-popover utility-more-menu" role="menu" data-testid="utility-more-menu">
                {hasInviteUrl && (
                  <button
                    type="button"
                    role="menuitem"
                    className="btn btn-secondary btn-compact"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onCopyInvite();
                    }}
                  >
                    Copy invite link
                  </button>
                )}
                {isHost && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="btn btn-secondary btn-compact"
                      disabled={!connected}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onToggleLock();
                      }}
                    >
                      {roomLocked ? 'Unlock room' : 'Lock room'}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="btn btn-secondary btn-compact"
                      disabled={!connected}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        onSwitchMode('call');
                      }}
                      data-testid="switch-to-call-button"
                    >
                      Switch to PrivateTime
                    </button>
                  </>
                )}
                {mode === 'study' && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="btn btn-secondary btn-compact"
                      disabled={!hasDeckPages}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setSaveVaultSignal((n) => n + 1);
                      }}
                    >
                      Save to Vault
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="btn btn-secondary btn-compact"
                      disabled={!hasDeckPages}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        setOpenPdfSignal((n) => n + 1);
                      }}
                    >
                      Export PDF
                    </button>
                  </>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="btn btn-secondary btn-compact"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    dispatchUi({ type: 'set-overlay', overlay: 'shortcuts' });
                  }}
                >
                  Keyboard shortcuts
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Persistent Filmstrip — stays at the exact same React position across Study <-> Hangout */}
      <div className="studio-filmstrip-slot">
        <Filmstrip mode={mode}>
          <StudyVideoStrip
            hangout={mode === 'hangout'}
            activePeerId={peerId}
            peers={peers}
            localFaceStream={rtc.localFaceStream}
            faceCameraActive={rtc.faceCameraActive}
            faceCameraBusy={rtc.faceCameraBusy}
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
      <main className="studio-main-slot">
        {mode === 'study' ? (
          <div
            className={`study-scene-grid${uiState.studyInspector ? ' with-inspector' : ''}`}
            data-testid="study-scene"
          >
            <section className="study-stage-column">
              <div className="study-stage-bar" role="tablist" aria-label="Study stage">
                <button
                  type="button"
                  role="tab"
                  aria-selected={uiState.studyStage === 'deck'}
                  className={`stage-tab-btn${uiState.studyStage === 'deck' ? ' active' : ''}`}
                  onClick={() =>
                    dispatchUi({
                      type: 'select-study-stage',
                      stage: 'deck',
                      screenAvailable: studyScreen.isAnyoneSharing,
                    })
                  }
                  data-testid="study-stage-tab-deck"
                >
                  Deck ({rtc.deck.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={uiState.studyStage === 'screen'}
                  disabled={!studyScreen.isAnyoneSharing}
                  className={`stage-tab-btn${uiState.studyStage === 'screen' ? ' active' : ''}`}
                  onClick={() =>
                    dispatchUi({
                      type: 'select-study-stage',
                      stage: 'screen',
                      screenAvailable: studyScreen.isAnyoneSharing,
                    })
                  }
                  data-testid="study-stage-tab-screen"
                >
                  Shared Screen
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={uiState.studyStage === 'live-desk'}
                  className={`stage-tab-btn${uiState.studyStage === 'live-desk' ? ' active' : ''}`}
                  onClick={() =>
                    dispatchUi({
                      type: 'select-study-stage',
                      stage: 'live-desk',
                      screenAvailable: studyScreen.isAnyoneSharing,
                    })
                  }
                  data-testid="study-stage-tab-livedesk"
                >
                  Live Desk
                </button>
                <button
                  type="button"
                  className="stage-tab-btn stage-add-btn"
                  onClick={() => {
                    dispatchUi({
                      type: 'select-study-stage',
                      stage: 'deck',
                      screenAvailable: studyScreen.isAnyoneSharing,
                    });
                    setOpenFilePickerSignal((n) => n + 1);
                  }}
                  data-testid="stage-add-page-button"
                >
                  + Add page
                </button>
              </div>

              {studyScreen.error && (
                <p role="status" className="study-inline-banner study-inline-error">
                  {studyScreen.error}
                </p>
              )}

              {/* Exclusive StudyStage: renders EXACTLY ONE of Deck, SharedScreen, or LiveDesk */}
              <div className="study-stage-viewport">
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
              <aside
                className="study-inspector"
                aria-label="Study inspector"
                data-testid="room-side-rail"
              >
                <div className="inspector-header">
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
                      People ({peers.length})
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
                      Info
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact inspector-close-btn"
                    aria-label="Close inspector"
                    onClick={() => dispatchUi({ type: 'select-study-inspector', tab: null })}
                  >
                    ×
                  </button>
                </div>

                <div className="inspector-body">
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
                      className="inspector-people-panel"
                    >
                      <div className="roster-header">
                        <h2 className="section-title">Connected roster ({peers.length}/4)</h2>
                        {rtc.roomLocal && (
                          <div data-testid="room-local">
                            <RouteBadge route="likely-local" />
                          </div>
                        )}
                      </div>

                      <ul className="roster-list" data-testid="roster-list">
                        {peers.map((peer) => {
                          const isSpeaking = Boolean(speakingByPeer[peer.peerId]);
                          const isRaised = Boolean(rtc.raisedHands[peer.peerId]);
                          const isSelf = peer.peerId === peerId;
                          const vol = peerVolumes[peer.peerId] ?? 1;
                          const localMuted = Boolean(peerLocalMuted[peer.peerId]);
                          return (
                            <li
                              key={peer.peerId}
                              className={`roster-item${isSpeaking ? ' speaking-active' : ''}`}
                              data-testid={`roster-peer-${peer.role}`}
                              data-peer-id={peer.peerId}
                            >
                              <div className="roster-row-top">
                                <span className="roster-name">
                                  {peer.nickname}
                                  {isSelf && ' (You)'}
                                </span>
                                <div className="roster-badges">
                                  {isSpeaking && (
                                    <span className="badge badge-success" data-testid="speaking-badge">
                                      Speaking
                                    </span>
                                  )}
                                  {isRaised && (
                                    <span className="badge badge-warning" data-testid="raised-hand-badge">
                                      Hand raised
                                    </span>
                                  )}
                                  <span
                                    className={`badge ${peer.role === 'host' ? 'badge-primary' : 'badge-neutral'}`}
                                  >
                                    {peer.role === 'host' ? 'Host' : 'Participant'}
                                  </span>
                                  {isHost && !isSelf && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-compact"
                                      disabled={!connected}
                                      onClick={() => onKickPeer(peer.peerId)}
                                      data-testid="kick-peer-button"
                                    >
                                      Remove
                                    </button>
                                  )}
                                </div>
                              </div>

                              {!isSelf && (
                                <div className="roster-row-meta">
                                  <span
                                    className="friend-link"
                                    data-testid="friend-link"
                                    data-state={rtc.peerStates[peer.peerId] ?? 'connecting'}
                                  >
                                    {rtc.peerStates[peer.peerId] ?? 'connecting'}
                                    <RouteBadge
                                      route={
                                        rtc.peerStates[peer.peerId] === 'connected'
                                          ? rtc.routes[peer.peerId]
                                          : undefined
                                      }
                                    />
                                    <RelayStatus
                                      state={rtc.peerStates[peer.peerId] ?? 'connecting'}
                                      route={rtc.routes[peer.peerId]}
                                      notice={rtc.relayNotices[peer.peerId] ?? null}
                                      onRetryDirect={() => rtc.retryDirect(peer.peerId)}
                                    />
                                  </span>

                                  <div
                                    className="peer-audio-control"
                                    data-testid={`peer-audio-control-${peer.peerId}`}
                                  >
                                    <input
                                      type="range"
                                      min={0}
                                      max={100}
                                      step={5}
                                      value={localMuted ? 0 : Math.round(vol * 100)}
                                      aria-label={`Volume for ${peer.nickname}`}
                                      onChange={(e) =>
                                        onPeerVolumeChange(peer.peerId, Number(e.target.value) / 100)
                                      }
                                      data-testid="peer-volume-slider"
                                    />
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-compact"
                                      aria-pressed={localMuted}
                                      onClick={() => onPeerLocalMuteToggle(peer.peerId)}
                                      data-testid="peer-local-mute"
                                    >
                                      {localMuted ? 'Unmute local' : 'Mute local'}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>

                      {rtc.micGranted && rtc.audioInputDevices.length > 0 && (
                        <div className="field-group" style={{ marginTop: '0.75rem' }}>
                          <label className="field-label" htmlFor="inspector-mic-select">
                            Microphone input
                          </label>
                          <select
                            id="inspector-mic-select"
                            className="theme-select"
                            aria-label="Microphone input"
                            value={rtc.selectedMicId}
                            onChange={(e) => void rtc.selectAudioInput(e.target.value)}
                            data-testid="mic-device-select"
                          >
                            {rtc.audioInputDevices.map((dev) => (
                              <option key={dev.deviceId} value={dev.deviceId}>
                                {dev.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}

                  {uiState.studyInspector === 'info' && (
                    <div
                      id="inspector-panel-info"
                      role="tabpanel"
                      aria-labelledby="inspector-tab-info"
                      className="inspector-info-panel"
                      data-testid="room-info-panel"
                    >
                      <h2 className="section-title">Network &amp; Support</h2>
                      <div className="info-group">
                        {isHost ? (
                          <label className="field-label" htmlFor="info-relay-policy">
                            Relay policy
                            <select
                              id="info-relay-policy"
                              className="theme-select"
                              data-testid="relay-policy"
                              value={policy}
                              disabled={!connected}
                              onChange={(e) =>
                                onSetRelayPolicy(
                                  e.target.value === 'direct-only' ? 'direct-only' : 'auto'
                                )
                              }
                            >
                              <option value="auto">Auto (Recommended)</option>
                              <option value="direct-only">Direct only (Zero relay)</option>
                            </select>
                          </label>
                        ) : (
                          <p className="muted-text" style={{ margin: 0 }}>
                            Relay policy:{' '}
                            <strong data-testid="active-policy">
                              {policy === 'auto' ? 'Auto' : 'Direct only'}
                            </strong>
                          </p>
                        )}
                        {isHost && (
                          <span className="muted-text" data-testid="active-policy">
                            {policy === 'auto' ? 'Auto' : 'Direct only'}
                          </span>
                        )}
                        <p className="muted-text" style={{ fontSize: '0.8rem', margin: 0 }}>
                          Auto requests a relay only when a direct peer link fails. Direct only
                          blocks new relay grants and renewals.
                        </p>
                      </div>

                      <div className="info-group">
                        <h3 className="sub-heading">Support &amp; diagnostics</h3>
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={onCopyPilotReport}
                          data-testid="copy-pilot-report-button"
                        >
                          Copy pilot debug report
                        </button>
                        {copyReportStatus && (
                          <span role="status" className="muted-text" style={{ fontSize: '0.8rem' }}>
                            {copyReportStatus}
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={() => dispatchUi({ type: 'set-overlay', overlay: 'shortcuts' })}
                          data-testid="open-shortcuts-button"
                        >
                          Keyboard shortcuts
                        </button>
                      </div>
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
              onSelectTab={(tab) => dispatchUi({ type: 'select-hangout-tab', tab })}
              claim={onClaimStage}
              connected={connected}
            />
          </Suspense>
        )}
      </main>

      {/* Row 4: Single-row StudioDock */}
      <nav
        className="studio-dock"
        aria-label="Room controls"
        data-testid="room-control-dock"
      >
        <button
          type="button"
          className={`btn btn-compact ${!effectiveMuted ? 'btn-primary' : 'btn-secondary'}`}
          aria-pressed={!effectiveMuted}
          onClick={() => void rtc.toggleMic()}
          data-testid="mic-toggle-button"
        >
          {rtc.pushToTalkActive ? 'PTT live' : rtc.isMuted ? 'Unmute' : 'Mute'}
        </button>

        {rtc.pushToTalkActive && (
          <span className="badge badge-primary dock-desktop-only" data-testid="ptt-active-badge">
            PTT
          </span>
        )}

        <button
          type="button"
          className={`btn btn-compact ${rtc.faceCameraActive ? 'btn-primary' : 'btn-secondary'}`}
          aria-pressed={rtc.faceCameraActive}
          disabled={rtc.faceCameraBusy}
          onClick={() => void rtc.toggleFaceCamera()}
          data-testid="dock-camera-button"
        >
          {rtc.faceCameraActive ? 'Cam off' : 'Camera'}
        </button>

        <button
          type="button"
          className={`btn btn-compact ${rtc.isHandRaised ? 'btn-primary' : 'btn-secondary'}`}
          aria-pressed={rtc.isHandRaised}
          onClick={rtc.toggleRaiseHand}
          data-testid="raise-hand-button"
        >
          {rtc.isHandRaised ? (
            <span>
              Lower<span className="utility-desktop-only"> hand</span>
            </span>
          ) : (
            'Hand'
          )}
        </button>

        {mode === 'study' && (
          <>
            <button
              type="button"
              className={`btn btn-compact ${studyScreen.isLocalSharing ? 'btn-danger' : 'btn-secondary'}`}
              disabled={
                !studyScreen.isLocalSharing &&
                (!studyScreen.supported || Boolean(presenter) || studyScreen.busy || !connected)
              }
              onClick={() => {
                if (studyScreen.isLocalSharing) {
                  studyScreen.stopScreenShare(true);
                } else {
                  void studyScreen.startScreenShare();
                }
              }}
              data-testid="study-screen-share-button"
            >
              {studyScreen.isLocalSharing ? 'Stop share' : 'Share'}
            </button>

            <button
              type="button"
              className={`btn btn-compact dock-desktop-only ${uiState.studyInspector === 'phone' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => dispatchUi({ type: 'select-study-inspector', tab: 'phone' })}
              data-testid="dock-phone-button"
            >
              Phone QR
            </button>

            <button
              type="button"
              className={`btn btn-compact ${uiState.studyInspector !== null ? 'btn-primary' : 'btn-secondary'}`}
              aria-expanded={uiState.studyInspector !== null}
              onClick={() => dispatchUi({ type: 'toggle-study-inspector', fallback: 'people' })}
              data-testid="toggle-side-rail"
            >
              {uiState.studyInspector !== null ? 'Hide panel' : `Panel (${remotePeers.length + 1})`}
            </button>
          </>
        )}

        {mode === 'hangout' && (
          <button
            type="button"
            className={`btn btn-compact ${uiState.hangoutDrawerOpen ? 'btn-primary' : 'btn-secondary'}`}
            aria-expanded={uiState.hangoutDrawerOpen}
            onClick={() => dispatchUi({ type: 'toggle-hangout-drawer' })}
            data-testid="toggle-hangout-drawer"
          >
            {uiState.hangoutDrawerOpen ? 'Hide chat' : 'Chat'}
          </button>
        )}

        <button
          type="button"
          className="btn btn-danger btn-compact"
          onClick={onLeaveRoom}
          data-testid="leave-room-button"
        >
          Leave
        </button>
      </nav>
    </div>
  );
}
