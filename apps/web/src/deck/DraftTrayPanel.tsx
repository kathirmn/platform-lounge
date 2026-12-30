import { MAX_DECK_PAGES } from '@platform-lounge/ink';
import type { RetakeTarget, TrayDraft } from './draftTray';
import { useObjectUrl } from './useObjectUrl';

interface DraftTrayProps {
  readonly drafts: readonly TrayDraft[];
  readonly retake: RetakeTarget | null;
  readonly deckSize: number;
  readonly freeSlots: number;
  readonly canPublish: boolean;
  readonly publishing: boolean;
  readonly pageNumber: (pageId: string) => number | null;
  readonly onRetake: (draftId: string) => void;
  readonly onEdit: (draftId: string) => void;
  readonly onMove: (draftId: string, delta: number) => void;
  readonly onRemove: (draftId: string) => void;
  readonly onPublish: () => void;
  /** Hides the tray. The drafts are kept. */
  readonly onClose: () => void;
}

function DraftThumb({ draft }: { readonly draft: TrayDraft }) {
  const url = useObjectUrl(draft.approved.bytes, draft.approved.mimeType);
  return url ? <img src={url} alt="" className="deck-thumb-image" /> : null;
}

export function DraftTray({
  drafts,
  retake,
  deckSize,
  freeSlots,
  canPublish,
  publishing,
  pageNumber,
  onRetake,
  onEdit,
  onMove,
  onRemove,
  onPublish,
  onClose,
}: DraftTrayProps) {
  const overLimit = freeSlots < 0;
  return (
    <section className="draft-review-card" aria-labelledby="draft-tray-heading" data-testid="draft-tray">
      <div className="panel-header">
        <h2 id="draft-tray-heading" className="section-title">
          Draft pages
        </h2>
        <span className="badge badge-neutral" data-testid="draft-tray-count">
          {drafts.length}/{MAX_DECK_PAGES}
        </span>
      </div>
      <div className="private-banner" data-testid="draft-tray-private">
        Only you can see these until you publish
      </div>
      <ol className="draft-list">
        {drafts.map((draft, index) => {
          const replaced = draft.replacesPageId ? pageNumber(draft.replacesPageId) : null;
          const name = `draft ${index + 1}`;
          return (
            <li
              key={draft.draftId}
              className="draft-item"
              data-testid="draft-item"
              data-label={draft.input.label}
            >
              <DraftThumb draft={draft} />
              <div className="draft-item-body">
                <strong>{replaced ? `Replaces page ${replaced}` : `Draft ${index + 1}`}</strong>
                <span className="muted-text">
                  {draft.input.label}
                  {draft.edits.inkBoost ? ' · Ink Boost' : ''}
                </span>
                {retake?.kind === 'draft' && retake.draftId === draft.draftId && (
                  <span className="muted-text">Your next photo replaces this one</span>
                )}
                <div className="action-row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    aria-label={`Move ${name} up`}
                    disabled={index === 0}
                    onClick={() => onMove(draft.draftId, -1)}
                    data-testid="draft-move-up"
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    aria-label={`Move ${name} down`}
                    disabled={index === drafts.length - 1}
                    onClick={() => onMove(draft.draftId, 1)}
                    data-testid="draft-move-down"
                  >
                    Down
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    aria-label={`Edit ${name}`}
                    onClick={() => onEdit(draft.draftId)}
                    data-testid="draft-edit"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    aria-label={`Retake ${name}`}
                    onClick={() => onRetake(draft.draftId)}
                    data-testid="draft-retake"
                  >
                    Retake
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    aria-label={`Remove ${name}`}
                    onClick={() => onRemove(draft.draftId)}
                    data-testid="draft-remove"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {overLimit && (
        <p className="feedback feedback-error" role="alert">
          A deck holds up to {MAX_DECK_PAGES} pages. Remove {-freeSlots} to publish.
        </p>
      )}
      {!canPublish && (
        <p className="muted-text">You can publish when a classmate is connected.</p>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!canPublish || overLimit || publishing}
        onClick={onPublish}
        data-testid="publish-deck-button"
      >
        {publishing
          ? 'Publishing…'
          : `${deckSize > 0 ? 'Add to deck' : 'Publish'}: ${drafts.length} ${drafts.length === 1 ? 'page' : 'pages'}`}
      </button>
      <button type="button" className="btn btn-secondary" onClick={onClose} data-testid="draft-tray-close">
        Close (keep drafts)
      </button>
    </section>
  );
}
