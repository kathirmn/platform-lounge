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
import type {
  ActiveSharedPageView,
  DeckPageView,
  OutboundTransferView,
  PublishItem,
} from './useStudyRoomRtc';

const PdfPreviewModal = lazy(() =>
  import('../export/PdfPreviewModal').then((m) => ({ default: m.PdfPreviewModal }))
);

export interface RoomMediaPanelProps {
  readonly activePeerId: string;
  readonly isHost: boolean;
  readonly peers: readonly PeerInfo[];
  readonly hasOpenDataChannel: boolean;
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
  readonly onRetryTransfer: (transferKey: string, recipientPeerId: string) => void;
  readonly drafts: DraftState;
  readonly onDraftsChange: (update: (prev: DraftState) => DraftState) => void;
  readonly activeSharedPage: ActiveSharedPageView | null;
  readonly inkStrokes: readonly InkStroke[];
  readonly remotePointers: readonly RemotePointerState[];
  readonly blindRound: BlindPinRoundState | null;
  readonly blindLocalDraft: LocalBlindPinDraft;
  readonly isInkLocked: boolean;
  readonly pageSummary: PageCorrectionSummary;
  readonly canvasTool: InkTool;
  readonly onCanvasToolChange: (tool: InkTool) => void;
  readonly vaultForbiddenTokens: readonly string[];
  readonly onCommitStroke: (stroke: InkStroke) => void;
  readonly onUndoStroke: () => void;
  readonly onPointerMove: (x: number, y: number) => void;
  readonly onPointerClear: () => void;
  readonly onStartBlindRound: () => void;
  readonly onUpdateBlindLocalDraft: (
    patch: Partial<Omit<LocalBlindPinDraft, 'lockedStatus'>>
  ) => void;
  readonly onLockBlindStatus: (status: 'ready' | 'pass') => void;
  readonly onRevealBlindRound: (allowMissing: boolean) => void;
  readonly onEndBlindRound: () => void;
  readonly onUpdatePageSummary: (summary: PageCorrectionSummary) => void;
  /** Typed signals from Study UtilityBar / StageBar (zero DOM click hacks). */
  readonly saveVaultSignal?: number;
  readonly openPdfSignal?: number;
  readonly openFilePickerSignal?: number;
}

export function RoomMediaPanel({
  activePeerId,
  isHost,
  peers,
  hasOpenDataChannel,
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
  saveVaultSignal = 0,
  openPdfSignal = 0,
  openFilePickerSignal = 0,
}: RoomMediaPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [singlePhoneOpen, setSinglePhoneOpen] = useState(false);
  const [localImportError, setLocalImportError] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [savingToVault, setSavingToVault] = useState(false);
  const [vaultSaveStatus, setVaultSaveStatus] = useState<string | null>(null);

  const deckSize = deck.filter(
    (page) => page.isOwn || peers.some((peer) => peer.peerId === page.fromPeerId)
  ).length;
  const freeSlots = MAX_DECK_PAGES - deckSize - newPageCount(drafts);
  const reviewing = drafts.incoming[0] ?? null;
  const pageNumber = (pageId: string) => {
    const i = deck.findIndex((p) => p.pageId === pageId);
    return i >= 0 ? i + 1 : null;
  };
  const replacingLabel = () => {
    const target = reviewing?.target;
    if (!target) return null;
    if (target.kind === 'page') {
      const n = pageNumber(target.pageId);
      return n ? `page ${n}` : 'page';
    }
    const i = drafts.tray.findIndex((d) => d.draftId === target.draftId);
    return i >= 0 ? `draft ${i + 1}` : 'draft';
  };

  // Auto-open the contextual Blind Pin & Notes sheet when a Blind Pin round becomes active.
  useEffect(() => {
    if (blindRound) {
      setNotesOpen(true);
    }
  }, [blindRound]);

  const handleSaveToVault = useCallback(() => {
    if (savingToVault || !deck.some((p) => p.image !== null)) return;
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
          `Saved ${record.pageCount} ${record.pageCount === 1 ? 'page' : 'pages'} to this device's offline vault.`
        );
      })
      .catch(() => {
        setVaultSaveStatus('Could not save deck to local browser storage.');
      })
      .finally(() => {
        setSavingToVault(false);
      });
  }, [deck, savingToVault, vaultForbiddenTokens]);

  const lastSaveVaultSignalRef = useRef(0);
  useEffect(() => {
    if (saveVaultSignal > 0 && saveVaultSignal !== lastSaveVaultSignalRef.current) {
      lastSaveVaultSignalRef.current = saveVaultSignal;
      handleSaveToVault();
    }
  }, [saveVaultSignal, handleSaveToVault]);

  useEffect(() => {
    if (deck.length > 0 && typeof navigator !== 'undefined' && navigator.onLine) {
      // Warm lazy PDF preview & exporter chunks so students can still export PDF if offline.
      void import('../export/PdfPreviewModal').catch(() => undefined);
      void import('@platform-lounge/export').catch(() => undefined);
    }
  }, [deck.length]);

  const lastOpenPdfSignalRef = useRef(0);
  useEffect(() => {
    if (openPdfSignal > 0 && openPdfSignal !== lastOpenPdfSignalRef.current && deck.some((p) => p.image !== null)) {
      lastOpenPdfSignalRef.current = openPdfSignal;
      setPdfPreviewOpen(true);
    }
  }, [openPdfSignal, deck]);

  const lastOpenFilePickerSignalRef = useRef(0);
  useEffect(() => {
    if (openFilePickerSignal > 0 && openFilePickerSignal !== lastOpenFilePickerSignalRef.current) {
      lastOpenFilePickerSignalRef.current = openFilePickerSignal;
      fileInputRef.current?.click();
    }
  }, [openFilePickerSignal]);

  const revealedPins = useMemo<readonly RevealedPinMarker[]>(() => {
    if (!blindRound || blindRound.phase !== 'revealed') return [];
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

  const readPhoto = async (file: File, index: number): Promise<PrivateDraftInput> => {
    const sanitized = await sanitizeAndNormalizeImage(
      new Uint8Array(await file.arrayBuffer()),
      file.type || 'image/png'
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
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    setLocalImportError(null);
    if (files.length === 1) {
      try {
        const draft = await readPhoto(files[0]!, 0);
        onDraftsChange((prev) => receiveDraft(prev, draft));
      } catch (err) {
        setLocalImportError(
          err instanceof Error ? err.message : 'Could not read that image file.'
        );
      }
      return;
    }

    const room = Math.max(0, freeSlots);
    if (room === 0) {
      setLocalImportError(
        `This room holds ${MAX_DECK_PAGES} pages. Remove or retake a page before adding more.`
      );
      return;
    }
    const chosen = files.slice(0, room);
    const errors: string[] = [];
    const added: { input: PrivateDraftInput; approved: ApprovedImage }[] = [];
    for (const [index, file] of chosen.entries()) {
      try {
        const input = await readPhoto(file, index);
        const processed = await renderApprovedDerivative(input.bytes, input.mimeType, {});
        added.push({
          input,
          approved: {
            bytes: processed.bytes,
            mimeType: processed.mimeType,
            label: input.label,
          },
        });
      } catch (err) {
        errors.push(
          `${file.name || 'Photo'}: ${err instanceof Error ? err.message : 'could not be prepared.'}`
        );
      }
    }
    if (added.length > 0) {
      onDraftsChange((prev) => addToTray(prev, added));
    }
    if (files.length > room) {
      errors.push(`Only ${room} more ${room === 1 ? 'page' : 'pages'} fit in this room's deck.`);
    }
    if (errors.length > 0) {
      setLocalImportError(errors.join(' '));
    }
  };

  const publishTray = async () => {
    if (publishing || drafts.tray.length === 0) return;
    setPublishing(true);
    try {
      const items: PublishItem[] = drafts.tray.map((d) => ({
        bytes: d.approved.bytes,
        mimeType: d.approved.mimeType,
        label: d.approved.label,
        ...(d.replacesPageId ? { replacesPageId: d.replacesPageId } : {}),
      }));
      const ok = await onPublishPages(items);
      if (ok) {
        onDraftsChange((prev) => ({ ...prev, tray: [] }));
      }
    } finally {
      setPublishing(false);
    }
  };

  const shareReviewed = async (approved: {
    bytes: Uint8Array;
    mimeType: 'image/jpeg' | 'image/png';
    label: string;
  }) => {
    const replacesPageId =
      reviewing?.target?.kind === 'page' ? reviewing.target.pageId : undefined;
    const shared = await onPublishPages([
      { ...approved, ...(replacesPageId ? { replacesPageId } : {}) },
    ]);
    if (shared) {
      onDraftsChange((prev) => (prev.incoming[0] === reviewing ? dropReviewed(prev) : prev));
    }
  };

  // Surface failed deliveries inline with Retry (hide noisy raw transfer counters).
  const failedTransfers = useMemo(() => {
    const list: Array<{ key: string; pageId: string; peerId: string; nickname: string; reason?: string }> = [];
    for (const item of outboundTransfers) {
      for (const rec of Object.values(item.recipients)) {
        if (rec.status === 'failed') {
          list.push({
            key: item.key,
            pageId: item.pageId,
            peerId: rec.peerId,
            nickname: rec.nickname,
            reason: rec.reason,
          });
        }
      }
    }
    return list;
  }, [outboundTransfers]);

  return (
    <div className="study-deck-workspace" data-testid="study-deck-workspace">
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

      {!reviewing && drafts.tray.length > 0 && drafts.closedTray === drafts.tray && (
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onDraftsChange((prev) => ({ ...prev, closedTray: undefined }))}
          data-testid="draft-tray-open"
        >
          Show drafts ({drafts.tray.length})
        </button>
      )}

      {drafts.retake && (
        <div className="study-inline-banner" role="status" data-testid="retake-armed">
          <span>
            Next photo replaces{' '}
            {drafts.retake.kind === 'page'
              ? `page ${pageNumber(drafts.retake.pageId) ?? ''}.`
              : 'this draft.'}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => onDraftsChange((prev) => ({ ...prev, retake: null }))}
          >
            Cancel retake
          </button>
        </div>
      )}

      {(transferError || localImportError) && (
        <div className="study-inline-banner study-inline-error" role="alert" data-testid="transfer-error">
          <span>{localImportError ?? transferError}</span>
        </div>
      )}

      {vaultSaveStatus && (
        <div className="study-inline-banner study-inline-success" role="status" data-testid="vault-save-feedback">
          <span>{vaultSaveStatus}</span>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => setVaultSaveStatus(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {failedTransfers.length > 0 && (
        <div className="study-inline-banner study-inline-error" role="alert" data-testid="outbound-transfers">
          {failedTransfers.map((f) => (
            <span key={`${f.key}:${f.peerId}`} className="recipient-row">
              <span data-testid="recipient-status">
                Page {pageNumber(f.pageId) ?? ''} to {f.nickname}: Failed
                {f.reason ? ` (${f.reason})` : ''}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => onRetryTransfer(f.key, f.peerId)}
                data-testid="retry-transfer-button"
              >
                Retry
              </button>
            </span>
          ))}
        </div>
      )}

      {activeSharedPage ? (
        <div className="study-canvas-shell">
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
              isInkLocked &&
              (blindLocalDraft.lockedStatus === 'thinking' ||
                blindLocalDraft.lockedStatus === 'ready')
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

          <div className="study-stage-footer">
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

            <div className="study-stage-footer-actions">
              <button
                type="button"
                className={`btn btn-compact ${notesOpen || blindRound ? 'btn-primary' : 'btn-secondary'}`}
                aria-expanded={notesOpen}
                onClick={() => setNotesOpen((v) => !v)}
                data-testid="toggle-blind-notes-button"
              >
                {blindRound ? 'Blind Pin active' : notesOpen ? 'Hide Blind Pin & Notes' : 'Blind Pin & Notes'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => setSinglePhoneOpen(true)}
                data-testid="use-this-phone-button"
              >
                Use this phone
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => fileInputRef.current?.click()}
                data-testid="pick-page-button"
              >
                Choose photos
              </button>
            </div>
          </div>

          {notesOpen && (
            <div className="study-contextual-sheet" data-testid="study-notes-sheet">
              <div className="study-contextual-sheet-header">
                <strong>Blind Pin &amp; Revision Notes</strong>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => setNotesOpen(false)}
                >
                  Close
                </button>
              </div>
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
            </div>
          )}
        </div>
      ) : (
        <div className="study-empty-stage" data-testid="study-empty-stage">
          <div className="study-empty-card">
            <h2>Shared Study Deck</h2>
            <p className="muted-text">
              Add up to {MAX_DECK_PAGES} photos from this device or pair your phone camera. Every
              photo stays private until you review and share it with classmates.
            </p>
            <div className="action-row" style={{ justifyContent: 'center' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => fileInputRef.current?.click()}
                data-testid="pick-page-button"
              >
                Choose photos
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setSinglePhoneOpen(true)}
                data-testid="use-this-phone-button"
              >
                Use this phone
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Contextual modals/overlays so review & capture never elongate the Study document */}
      {singlePhoneOpen && (
        <div className="studio-modal-scrim" role="dialog" aria-modal="true" aria-label="Capture photo">
          <div className="studio-modal-body">
            <SinglePhoneCaptureModal
              onCaptured={(draft) => {
                setSinglePhoneOpen(false);
                onDraftsChange((prev) => receiveDraft(prev, draft));
              }}
              onCancel={() => setSinglePhoneOpen(false)}
            />
          </div>
        </div>
      )}

      {reviewing && (
        <div className="studio-modal-scrim" role="dialog" aria-modal="true" aria-label="Private draft review">
          <div className="studio-modal-body">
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
          </div>
        </div>
      )}

      {!reviewing && drafts.tray.length > 0 && drafts.closedTray !== drafts.tray && (
        <div className="studio-modal-scrim" role="dialog" aria-modal="true" aria-label="Private draft tray">
          <div className="studio-modal-body">
            <DraftTray
              drafts={drafts.tray}
              retake={drafts.retake}
              deckSize={deckSize}
              freeSlots={freeSlots}
              canPublish={hasOpenDataChannel}
              publishing={publishing}
              pageNumber={pageNumber}
              onRetake={(draftId) => {
                // Close the tray so the photo picker and camera can be used.
                onDraftsChange((prev) => ({
                  ...prev,
                  retake: { kind: 'draft', draftId },
                  closedTray: prev.tray,
                }));
              }}
              onClose={() => onDraftsChange((prev) => ({ ...prev, closedTray: prev.tray }))}
              onEdit={(draftId) => onDraftsChange((prev) => editDraft(prev, draftId))}
              onMove={(draftId, delta) => onDraftsChange((prev) => moveDraft(prev, draftId, delta))}
              onRemove={(draftId) => onDraftsChange((prev) => removeDraft(prev, draftId))}
              onPublish={() => void publishTray()}
            />
          </div>
        </div>
      )}

      {pdfPreviewOpen && (
        <Suspense fallback={<p className="muted-text">Loading offline PDF exporter…</p>}>
          <PdfPreviewModal
            pages={deck}
            onClose={() => setPdfPreviewOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
