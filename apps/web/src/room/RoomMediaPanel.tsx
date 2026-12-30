import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { renderApprovedDerivative, sanitizeAndNormalizeImage } from '@platform-lounge/camera';
import { MAX_DECK_PAGES } from '@platform-lounge/ink';
import type {
  BlindPinRoundState,
  InkStroke,
  InkTool,
  LocalBlindPinDraft,
  PageCorrectionSummary,
  RemotePointerState,
} from '@platform-lounge/ink';
import type { PeerInfo } from '@platform-lounge/protocol';
import type { PeerConnectionState } from '@platform-lounge/rtc';
import { BlindPinPanel } from '../canvas/BlindPinPanel';
import { getPinColorForIndex } from '../canvas/pinColors';
import { StudyCanvas, type RevealedPinMarker } from '../canvas/StudyCanvas';
import { DeckStrip } from '../deck/DeckStrip';
import { DraftTray } from '../deck/DraftTrayPanel';
import {
  acceptReviewed,
  addToTray,
  dropReviewed,
  editDraft,
  moveDraft,
  newPageCount,
  receiveDraft,
  removeDraft,
  type ApprovedImage,
  type DraftState,
  type PrivateDraftInput,
} from '../deck/draftTray';
import { getStudyVault } from '../vault/db';
import { buildSanitizedVaultDeck } from '../vault/sanitize';
import { PrivateDraftReview } from './PrivateDraftReview';
import { SinglePhoneCaptureModal } from './SinglePhoneCaptureModal';
import { generateSyntheticTestPng } from './syntheticImage';
import type {
  ActiveSharedPageView,
  DeckPageView,
  OutboundTransferView,
  PublishItem,
} from './useStudyRoomRtc';

const PdfPreviewModal = lazy(() =>
  import('../export/PdfPreviewModal').then((m) => ({ default: m.PdfPreviewModal }))
);

interface RemoteAudioElementProps {
  readonly peerId: string;
  readonly nickname: string;
  readonly stream: MediaStream;
  readonly controlledVolume?: number;
  readonly controlledLocalMuted?: boolean;
  readonly onVolumeChange?: (volume: number) => void;
  readonly onLocalMuteToggle?: () => void;
  readonly report: (peerId: string, blocked: boolean) => void;
}

function RemoteAudioElement({
  peerId,
  nickname,
  stream,
  controlledVolume,
  controlledLocalMuted,
  onVolumeChange,
  onLocalMuteToggle,
  report,
}: RemoteAudioElementProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [internalVolume, setInternalVolume] = useState(1);
  const [internalLocalMuted, setInternalLocalMuted] = useState(false);

  const volume = controlledVolume ?? internalVolume;
  const localMuted = controlledLocalMuted ?? internalLocalMuted;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) {
      return;
    }
    el.srcObject = stream;
    let active = true;
    void el.play().then(
      () => active && report(peerId, false),
      () => active && report(peerId, true)
    );
    return () => {
      active = false;
      el.srcObject = null;
      report(peerId, false);
    };
  }, [stream, peerId, report]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = localMuted ? 0 : volume;
    el.muted = localMuted;
  }, [volume, localMuted]);

  const handleVolumeChange = (next: number) => {
    setInternalVolume(next);
    onVolumeChange?.(next);
    if (next > 0 && localMuted) {
      setInternalLocalMuted(false);
      onLocalMuteToggle?.();
    }
  };

  const handleLocalMuteToggle = () => {
    setInternalLocalMuted((prev) => !prev);
    onLocalMuteToggle?.();
  };

  return (
    <div className="peer-audio-control" data-testid={`peer-audio-control-${peerId}`}>
      <audio
        ref={audioRef}
        data-remote-peer={peerId}
        autoPlay
        playsInline
        data-testid={`remote-audio-${peerId}`}
      />
      <span className="peer-audio-name">{nickname}</span>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={localMuted ? 0 : Math.round(volume * 100)}
        aria-label={`Volume for ${nickname}`}
        onChange={(e) => handleVolumeChange(Number(e.target.value) / 100)}
        data-testid="peer-volume-slider"
      />
      <span className="muted-text" style={{ minWidth: '2.6rem', fontSize: '0.8rem' }}>
        {localMuted ? '0%' : `${Math.round(volume * 100)}%`}
      </span>
      <button
        type="button"
        className="btn btn-secondary btn-compact"
        aria-pressed={localMuted}
        onClick={handleLocalMuteToggle}
        data-testid="peer-local-mute"
      >
        {localMuted ? 'Unmute local' : 'Mute local'}
      </button>
    </div>
  );
}

interface RoomMediaPanelProps {
  voiceOnly?: boolean;
  readonly activePeerId: string;
  readonly isHost: boolean;
  readonly peers: readonly PeerInfo[];
  readonly rtcState: PeerConnectionState;
  readonly isMuted: boolean;
  readonly micGranted: boolean;
  readonly micError: string | null;
  readonly pushToTalkActive?: boolean;
  readonly audioInputDevices?: readonly { readonly deviceId: string; readonly label: string }[];
  readonly selectedMicId?: string;
  readonly onSelectAudioInput?: (deviceId: string) => void;
  readonly peerVolumes?: Readonly<Record<string, number>>;
  readonly peerLocalMuted?: Readonly<Record<string, boolean>>;
  readonly onPeerVolumeChange?: (peerId: string, volume: number) => void;
  readonly onPeerLocalMuteToggle?: (peerId: string) => void;
  readonly hasOpenDataChannel: boolean;
  readonly remoteStreams: Record<string, MediaStream>;
  readonly onToggleMic: () => void;
  readonly outboundTransfers: readonly OutboundTransferView[];
  readonly transferError: string | null;
  readonly deck: readonly DeckPageView[];
  readonly viewedPageId: string | null;
  readonly presenterPageId: string | null;
  readonly onPublishPages: (items: readonly PublishItem[]) => Promise<boolean>;
  readonly onSelectPage: (pageId: string) => void;
  readonly onMovePage: (pageId: string, delta: number) => void;
  readonly onRemovePage: (pageId: string) => void;
  readonly onCloseDeck: () => void;
  readonly onRequestMissingPage: (pageId: string) => void;
  readonly onRetryTransfer: (key: string, peerId: string) => void;
  readonly drafts: DraftState;
  readonly onDraftsChange: React.Dispatch<React.SetStateAction<DraftState>>;
  readonly activeSharedPage: ActiveSharedPageView | null;
  readonly inkStrokes: readonly InkStroke[];
  readonly remotePointers: readonly RemotePointerState[];
  readonly blindRound: BlindPinRoundState | null;
  readonly blindLocalDraft: LocalBlindPinDraft;
  readonly isInkLocked: boolean;
  readonly pageSummary: PageCorrectionSummary;
  readonly canvasTool?: InkTool;
  readonly onCanvasToolChange?: (tool: InkTool) => void;
  readonly vaultForbiddenTokens?: readonly string[];
  readonly onCommitStroke: (stroke: InkStroke) => void;
  readonly onUndoStroke: (strokeId?: string) => void;
  readonly onPointerMove: (x: number, y: number) => void;
  readonly onPointerClear: () => void;
  readonly onStartBlindRound: () => void;
  readonly onUpdateBlindLocalDraft: (
    patch: Partial<Omit<LocalBlindPinDraft, 'lockedStatus'>>
  ) => void;
  readonly onLockBlindStatus: (status: 'ready' | 'pass') => void;
  readonly onRevealBlindRound: (allowMissing: boolean) => void;
  readonly onEndBlindRound: () => void;
  readonly onUpdatePageSummary: (next: PageCorrectionSummary) => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export function RoomMediaPanel({
  voiceOnly,
  activePeerId,
  isHost,
  peers,
  rtcState,
  isMuted,
  micGranted,
  micError,
  pushToTalkActive = false,
  audioInputDevices = [],
  selectedMicId = '',
  onSelectAudioInput,
  peerVolumes,
  peerLocalMuted,
  onPeerVolumeChange,
  onPeerLocalMuteToggle,
  hasOpenDataChannel,
  remoteStreams,
  onToggleMic,
  outboundTransfers,
  transferError,
  deck,
  viewedPageId,
  presenterPageId,
  onPublishPages,
  onSelectPage,
  onMovePage,
  onRemovePage,
  onCloseDeck,
  onRequestMissingPage,
  onRetryTransfer,
  drafts,
  onDraftsChange,
  activeSharedPage,
  inkStrokes,
  remotePointers,
  blindRound,
  blindLocalDraft,
  isInkLocked,
  pageSummary,
  canvasTool,
  onCanvasToolChange,
  vaultForbiddenTokens,
  onCommitStroke,
  onUndoStroke,
  onPointerMove,
  onPointerClear,
  onStartBlindRound,
  onUpdateBlindLocalDraft,
  onLockBlindStatus,
  onRevealBlindRound,
  onEndBlindRound,
  onUpdatePageSummary,
}: RoomMediaPanelProps) {
  const [vaultSaveStatus, setVaultSaveStatus] = useState<string | null>(null);
  const [savingToVault, setSavingToVault] = useState(false);
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const reportPlayback = useCallback((id: string, denied: boolean) => {
    setBlocked((prev) => {
      if (prev.has(id) === denied) return prev;
      const next = new Set(prev);
      if (denied) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [singlePhoneOpen, setSinglePhoneOpen] = useState(false);
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const publishingRef = useRef(false);
  const [localImportError, setLocalImportError] = useState<string | null>(null);

  const revealedPins: readonly RevealedPinMarker[] = useMemo(() => {
    if (!blindRound || blindRound.phase !== 'revealed') {
      return [];
    }
    const markers: RevealedPinMarker[] = [];
    blindRound.participants.forEach((pid, idx) => {
      const ans = blindRound.revealedAnswers[pid];
      if (ans?.state === 'answered' && ans.pin) {
        markers.push({
          label: `#${idx + 1}`,
          color: getPinColorForIndex(idx),
          point: ans.pin,
        });
      }
    });
    return markers;
  }, [blindRound]);

  const remoteEntries = Object.entries(remoteStreams);

  useEffect(() => {
    if (deck.length > 0 && typeof navigator !== 'undefined' && navigator.onLine) {
      // Warm lazy PDF preview & exporter chunks so students can still export PDF if offline.
      void import('../export/PdfPreviewModal').catch(() => undefined);
      void import('@platform-lounge/export').catch(() => undefined);
    }
  }, [deck.length]);

  const handleUnlockAudio = () => {
    document.querySelectorAll<HTMLAudioElement>('audio[data-remote-peer]').forEach((el) => {
      const id = el.dataset.remotePeer;
      if (id && blocked.has(id)) {
        void el.play().then(() => reportPlayback(id, false), () => reportPlayback(id, true));
      }
    });
  };

  const receivedPages = deck.filter((page) => !page.isOwn && page.image);
  const reviewing = drafts.incoming[0];
  // Pages of students who left do not count toward the limit.
  const deckSize = deck.filter(
    (page) => page.isOwn || peers.some((peer) => peer.peerId === page.fromPeerId)
  ).length;
  const freeSlots = MAX_DECK_PAGES - deckSize - newPageCount(drafts);

  const pageNumber = (pageId: string): number | null =>
    deck.findIndex((page) => page.pageId === pageId) + 1 || null;

  const replacingLabel = (): string | null => {
    const target = reviewing?.target;
    if (!target) return null;
    if (target.kind === 'page') return `page ${pageNumber(target.pageId) ?? ''}`.trim();
    return `draft ${drafts.tray.findIndex((draft) => draft.draftId === target.draftId) + 1}`;
  };

  const readPhoto = async (file: File, index: number): Promise<PrivateDraftInput> => {
    const sanitized = await sanitizeAndNormalizeImage(
      new Uint8Array(await file.arrayBuffer()),
      file.type
    );
    return {
      draftId: `local_${Date.now()}_${index}`,
      source: 'local-picker',
      label: file.name || 'selected-photo.jpg',
      bytes: sanitized.bytes,
      mimeType: sanitized.mimeType,
    };
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    setLocalImportError(null);
    try {
      if (files.length === 1) {
        const draft = await readPhoto(files[0]!, 0);
        onDraftsChange((prev) => receiveDraft(prev, draft));
      } else if (files.length > freeSlots) {
        setLocalImportError(
          `A deck holds up to ${MAX_DECK_PAGES} pages. You can add ${Math.max(0, freeSlots)} more.`
        );
      } else if (files.length > 1) {
        // Several photos go straight to the private tray, where each can still be edited.
        const ready: { input: PrivateDraftInput; approved: ApprovedImage }[] = [];
        for (const [index, file] of files.entries()) {
          const input = await readPhoto(file, index);
          const { bytes, mimeType } = await renderApprovedDerivative(input.bytes, input.mimeType, {});
          ready.push({ input, approved: { bytes, mimeType, label: input.label } });
        }
        onDraftsChange((prev) => addToTray(prev, ready));
      }
    } catch (err) {
      setLocalImportError(
        err instanceof Error ? err.message : 'Could not open the selected image file.'
      );
    }
  };

  /** One publish at a time, so a double tap cannot share the same photo twice. */
  const publishOnce = async (items: readonly PublishItem[]): Promise<boolean> => {
    if (publishingRef.current) return false;
    publishingRef.current = true;
    setPublishing(true);
    const published = await onPublishPages(items).catch(() => false);
    publishingRef.current = false;
    setPublishing(false);
    return published;
  };

  const publishTray = async () => {
    const batch = drafts.tray;
    const published = await publishOnce(
      batch.map(({ approved, replacesPageId }) => ({
        ...approved,
        ...(replacesPageId ? { replacesPageId } : {}),
      }))
    );
    if (published) {
      onDraftsChange((prev) => ({
        ...prev,
        tray: prev.tray.filter((draft) => !batch.includes(draft)),
      }));
    }
  };

  const shareReviewed = async (approved: ApprovedImage) => {
    const target = reviewing?.target;
    const shared = await publishOnce([
      { ...approved, ...(target?.kind === 'page' ? { replacesPageId: target.pageId } : {}) },
    ]);
    if (shared) {
      onDraftsChange((prev) => (prev.incoming[0] === reviewing ? dropReviewed(prev) : prev));
    }
  };

  const handleSendSynthetic = () => {
    const { bytes, mimeType, label } = generateSyntheticTestPng();
    // Sending again while the test page is open retakes it, like a new photo of the same page.
    const current = outboundTransfers.find(
      (item) => item.pageId === viewedPageId && item.label === label
    );
    void onPublishPages([
      { bytes, mimeType, label, ...(current ? { replacesPageId: current.pageId } : {}) },
    ]);
  };

  return (
    <>
      <section className="voice-panel" aria-labelledby="voice-heading" data-testid="voice-panel">
        <div className="panel-header">
          <h2 id="voice-heading" className="section-title">
            Voice &amp; peer link
          </h2>
          <span
            className={`badge ${
              rtcState === 'connected'
                ? 'badge-success'
                : rtcState === 'failed'
                  ? 'badge-warning'
                  : 'badge-neutral'
            }`}
            data-testid="rtc-connection-state"
          >
            P2P: {rtcState}
          </span>
        </div>

        <p className="panel-note">
          Camera starts off and microphone starts muted. Microphone access is requested only when you click
          Unmute (mono Opus 24–40 kbps).
        </p>

        <div className="action-row">
          <button
            type="button"
            className={`btn ${isMuted ? 'btn-primary' : 'btn-secondary'}`}
            onClick={onToggleMic}
            data-testid="mic-toggle-button"
          >
            {isMuted ? (micGranted ? 'Unmute mic' : 'Unmute / Enable mic') : 'Mute mic'}
          </button>

          <span
            className={`badge ${isMuted && !pushToTalkActive ? 'badge-neutral' : 'badge-success'}`}
            data-testid="mic-state-badge"
          >
            {pushToTalkActive ? 'Push-to-talk live' : isMuted ? 'Mic muted' : 'Mic live'}
          </span>

          {pushToTalkActive && (
            <span className="badge badge-primary" role="status" data-testid="ptt-active-badge">
              Push-to-talk active
            </span>
          )}

          {micGranted && audioInputDevices.length > 0 && onSelectAudioInput && (
            <label className="mic-select-label">
              <span className="muted-text" style={{ fontSize: '0.8rem' }}>
                Mic:
              </span>
              <select
                className="mic-select"
                aria-label="Microphone input"
                value={selectedMicId}
                onChange={(e) => onSelectAudioInput(e.target.value)}
                data-testid="mic-device-select"
              >
                {audioInputDevices.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {blocked.size > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={handleUnlockAudio}
              data-testid="unlock-audio-button"
            >
              Enable speaker audio
            </button>
          )}
        </div>

        {micError && (
          <div className="feedback feedback-error" role="alert" data-testid="mic-permission-error">
            {micError}
          </div>
        )}

        <div className="remote-audio-status" data-testid="remote-audio-count">
          Remote audio tracks: {remoteEntries.length}
        </div>

        {remoteEntries.map(([peerId, stream]) => {
          const peerName = peers.find((p) => p.peerId === peerId)?.nickname ?? 'Classmate';
          return (
            <RemoteAudioElement
              key={peerId}
              peerId={peerId}
              nickname={peerName}
              stream={stream}
              controlledVolume={peerVolumes?.[peerId]}
              controlledLocalMuted={peerLocalMuted?.[peerId]}
              onVolumeChange={onPeerVolumeChange ? (v) => onPeerVolumeChange(peerId, v) : undefined}
              onLocalMuteToggle={onPeerLocalMuteToggle ? () => onPeerLocalMuteToggle(peerId) : undefined}
              report={reportPlayback}
            />
          );
        })}
      </section>

      {!voiceOnly && <>
      {singlePhoneOpen && (
        <SinglePhoneCaptureModal
          onCaptured={(draft) => {
            setSinglePhoneOpen(false);
            onDraftsChange((prev) => receiveDraft(prev, draft));
          }}
          onCancel={() => setSinglePhoneOpen(false)}
        />
      )}

      {drafts.retake && (
        <div className="feedback" role="status" data-testid="retake-armed">
          <p>
            Your next photo replaces{' '}
            {drafts.retake.kind === 'page'
              ? `page ${pageNumber(drafts.retake.pageId) ?? ''}. Other pages and their ink stay as they are.`
              : 'this draft.'}
          </p>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => onDraftsChange((prev) => ({ ...prev, retake: null }))}
          >
            Cancel retake
          </button>
        </div>
      )}

      {reviewing && (
        <PrivateDraftReview
          key={reviewing.input.draftId}
          item={reviewing}
          replacing={replacingLabel()}
          waitingCount={drafts.incoming.length - 1}
          canShareWithRoom={hasOpenDataChannel}
          deckFull={freeSlots <= 0}
          onDiscard={() => onDraftsChange(dropReviewed)}
          onShareApproved={(approved) => void shareReviewed(approved)}
          onAddToTray={(approved, edits) =>
            onDraftsChange((prev) => acceptReviewed(prev, approved, edits))
          }
        />
      )}

      {drafts.tray.length > 0 && (
        <DraftTray
          drafts={drafts.tray}
          retake={drafts.retake}
          deckSize={deckSize}
          freeSlots={freeSlots}
          canPublish={hasOpenDataChannel}
          publishing={publishing}
          pageNumber={pageNumber}
          onRetake={(draftId) =>
            onDraftsChange((prev) => ({ ...prev, retake: { kind: 'draft', draftId } }))
          }
          onEdit={(draftId) => onDraftsChange((prev) => editDraft(prev, draftId))}
          onMove={(draftId, delta) => onDraftsChange((prev) => moveDraft(prev, draftId, delta))}
          onRemove={(draftId) => onDraftsChange((prev) => removeDraft(prev, draftId))}
          onPublish={() => void publishTray()}
        />
      )}

      {deck.length > 0 && (
        <DeckStrip
          pages={deck}
          viewedPageId={viewedPageId}
          presenterPageId={isHost ? null : presenterPageId}
          retakePageId={drafts.retake?.kind === 'page' ? drafts.retake.pageId : null}
          transfers={outboundTransfers}
          onSelect={onSelectPage}
          onRetake={(pageId) =>
            onDraftsChange((prev) => ({ ...prev, retake: { kind: 'page', pageId } }))
          }
          onMove={onMovePage}
          onRemove={onRemovePage}
          onCloseDeck={onCloseDeck}
          onRequestMissing={onRequestMissingPage}
        />
      )}

      {activeSharedPage && (
        <>
          <StudyCanvas
            page={activeSharedPage.meta}
            imageUrl={activeSharedPage.objectUrl}
            strokes={inkStrokes}
            remotePointers={remotePointers}
            authorPeerId={activePeerId}
            mode="room"
            inkLocked={isInkLocked}
            tool={canvasTool}
            onToolChange={onCanvasToolChange}
            blindPinDraftPoint={
              isInkLocked && blindLocalDraft.lockedStatus === 'thinking'
                ? (blindLocalDraft.pin ?? null)
                : isInkLocked && blindLocalDraft.lockedStatus === 'ready'
                  ? (blindLocalDraft.pin ?? null)
                  : null
            }
            onPlaceBlindPin={
              isInkLocked && blindLocalDraft.lockedStatus === 'thinking'
                ? (pt) => onUpdateBlindLocalDraft({ pin: pt })
                : undefined
            }
            revealedPins={revealedPins}
            onCommitStroke={onCommitStroke}
            onUndo={onUndoStroke}
            onPointerMove={onPointerMove}
            onPointerClear={onPointerClear}
          />

          <div className="action-row" style={{ marginBottom: '0.75rem' }}>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              disabled={savingToVault || !deck.some((p) => p.image !== null)}
              onClick={() => {
                setSavingToVault(true);
                setVaultSaveStatus(null);
                const record = buildSanitizedVaultDeck({
                  pages: deck,
                  forbiddenTokens: vaultForbiddenTokens,
                });
                if (!record) {
                  setSavingToVault(false);
                  setVaultSaveStatus('No approved pages ready to save yet.');
                  return;
                }
                void getStudyVault()
                  .saveDeck(record)
                  .then(() => {
                    setVaultSaveStatus(
                      `Saved ${record.pageCount} ${record.pageCount === 1 ? 'page' : 'pages'} to this device's offline vault (names, room code & raw guesses excluded).`
                    );
                  })
                  .catch(() => {
                    setVaultSaveStatus('Could not save deck to local browser storage.');
                  })
                  .finally(() => {
                    setSavingToVault(false);
                  });
              }}
              data-testid="save-deck-vault-button"
            >
              {savingToVault ? 'Saving locally…' : 'Save deck to this device'}
            </button>
          </div>

          {vaultSaveStatus && (
            <p
              className="feedback feedback-success"
              role="status"
              data-testid="vault-save-feedback"
            >
              {vaultSaveStatus}
            </p>
          )}

          <BlindPinPanel
            isHost={isHost}
            activePeerId={activePeerId}
            peers={peers}
            round={blindRound}
            localDraft={blindLocalDraft}
            summary={pageSummary}
            onStartRound={onStartBlindRound}
            onUpdateLocalDraft={onUpdateBlindLocalDraft}
            onLockStatus={onLockBlindStatus}
            onReveal={onRevealBlindRound}
            onEndRound={onEndBlindRound}
            onUpdateSummary={onUpdatePageSummary}
            onOpenPdfPreview={() => setPdfPreviewOpen(true)}
          />

          {pdfPreviewOpen && (
            <Suspense fallback={<p className="muted-text">Loading offline PDF exporter…</p>}>
              <PdfPreviewModal
                pages={deck}
                onClose={() => setPdfPreviewOpen(false)}
              />
            </Suspense>
          )}
        </>
      )}

      <section
        className="transfer-panel"
        aria-labelledby="transfer-heading"
        data-testid="page-transfer-panel"
      >
        <div className="panel-header">
          <h2 id="transfer-heading" className="section-title">
            Page delivery (DataChannel)
          </h2>
          <span
            className={`badge ${hasOpenDataChannel ? 'badge-success' : 'badge-neutral'}`}
            data-testid="datachannel-state"
          >
            {hasOpenDataChannel ? 'Channel ready' : 'Waiting for peer'}
          </span>
        </div>

        <p className="panel-note">
          Capture with this device or pick up to {MAX_DECK_PAGES} photos. Review them privately
          (crop, EXIF strip, Ink Boost) before sharing directly with classmates.
        </p>

        <div className="action-row">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="sr-only"
            onChange={(e) => {
              void handleFileChange(e);
            }}
            data-testid="page-file-input"
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setSinglePhoneOpen(true)}
            data-testid="use-this-phone-button"
          >
            Use this phone
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => fileInputRef.current?.click()}
            data-testid="pick-page-button"
          >
            Choose photos
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!hasOpenDataChannel}
            onClick={handleSendSynthetic}
            data-testid="send-synthetic-page-button"
          >
            Send 1.5 MB synthetic test image
          </button>
        </div>

        {(transferError || localImportError) && (
          <div className="feedback feedback-error" role="alert" data-testid="transfer-error">
            {localImportError ?? transferError}
          </div>
        )}

        {outboundTransfers.length > 0 && (
          <div className="transfer-list" data-testid="outbound-transfers">
            <h3 className="sub-heading">Sent pages</h3>
            {outboundTransfers.map((item) => (
              <div key={item.key} className="transfer-row">
                <div className="transfer-meta">
                  <strong>
                    Page {pageNumber(item.pageId)} · {item.label}
                  </strong>
                  <span className="muted-text">{formatBytes(item.byteLength)}</span>
                </div>
                <div className="recipient-list">
                  {Object.values(item.recipients).map((rec) => (
                    <div key={rec.peerId} className="recipient-row">
                      <span>{rec.nickname}</span>
                      <span
                        className={`badge ${
                          rec.status === 'delivered'
                            ? 'badge-success'
                            : rec.status === 'failed'
                              ? 'badge-warning'
                              : 'badge-neutral'
                        }`}
                        data-testid="recipient-status"
                      >
                        {rec.status === 'delivered'
                          ? 'Delivered'
                          : rec.status === 'failed'
                            ? `Failed${rec.reason ? ` (${rec.reason})` : ''}`
                            : 'Sending…'}
                      </span>
                      {rec.status === 'failed' && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-compact"
                          onClick={() => onRetryTransfer(item.key, rec.peerId)}
                          data-testid="retry-transfer-button"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {receivedPages.length > 0 && (
          <div className="received-gallery" data-testid="received-pages">
            <h3 className="sub-heading">Received pages ({receivedPages.length})</h3>
            {receivedPages.map((page) => (
              <figure
                key={page.pageId}
                className="received-card"
                data-testid="received-page-card"
              >
                <img
                  src={page.image!.objectUrl}
                  alt={`Shared study page from ${page.publisherName}`}
                  className="received-image"
                />
                <figcaption className="received-caption">
                  From <strong>{page.publisherName}</strong> · {formatBytes(page.image!.bytes.byteLength)} ·{' '}
                  {page.image!.receivedAt}
                </figcaption>
              </figure>
            ))}
          </div>
        )}
      </section>
      </>}
    </>
  );
}
