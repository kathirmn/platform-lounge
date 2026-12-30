import type { DeckPageView, OutboundTransferView } from '../room/useStudyRoomRtc';

interface DeckStripProps {
  readonly pages: readonly DeckPageView[];
  readonly viewedPageId: string | null;
  /** The page the host is on, or null on the host's own screen. */
  readonly presenterPageId: string | null;
  readonly retakePageId: string | null;
  readonly transfers: readonly OutboundTransferView[];
  readonly onSelect: (pageId: string) => void;
  readonly onRetake: (pageId: string) => void;
  readonly onMove: (pageId: string, delta: number) => void;
  readonly onRemove: (pageId: string) => void;
  readonly onCloseDeck: () => void;
  readonly onRequestMissing: (pageId: string) => void;
}

function receiptText(transfer: OutboundTransferView | undefined): string | null {
  const receipts = Object.values(transfer?.recipients ?? {});
  if (receipts.length === 0) return null;
  const failed = receipts.filter((r) => r.status === 'failed').length;
  const delivered = receipts.filter((r) => r.status === 'delivered').length;
  if (failed > 0) return `${failed} failed`;
  return delivered === receipts.length ? 'Delivered' : `Sent ${delivered}/${receipts.length}`;
}

/** Everyone browses the deck on their own. Following the presenter is always a choice. */
export function DeckStrip({
  pages,
  viewedPageId,
  presenterPageId,
  retakePageId,
  transfers,
  onSelect,
  onRetake,
  onMove,
  onRemove,
  onCloseDeck,
  onRequestMissing,
}: DeckStripProps) {
  const viewedIndex = pages.findIndex((page) => page.pageId === viewedPageId);
  const viewed = pages[viewedIndex];
  const presenterIndex = pages.findIndex((page) => page.pageId === presenterPageId);
  const own = pages.filter((page) => page.isOwn);
  const ownIndex = own.findIndex((page) => page.pageId === viewedPageId);

  return (
    <section className="deck-panel" aria-labelledby="deck-heading" data-testid="deck-strip">
      <div className="panel-header">
        <h2 id="deck-heading" className="section-title">
          Study pages
        </h2>
        <span className="badge badge-neutral" data-testid="deck-position">
          {viewedIndex + 1}/{pages.length}
        </span>
      </div>

      <div className="deck-thumbs">
        {pages.map((page, index) => {
          const receipt = page.isOwn
            ? receiptText(transfers.find((transfer) => transfer.key === page.key))
            : null;
          return (
            <button
              key={page.pageId}
              type="button"
              className={`deck-thumb ${page.pageId === viewedPageId ? 'deck-thumb-active' : ''}`}
              aria-current={page.pageId === viewedPageId ? 'page' : undefined}
              aria-label={`Open page ${index + 1} of ${pages.length} from ${page.isOwn ? 'you' : page.publisherName}`}
              onClick={() => onSelect(page.pageId)}
              data-testid="deck-thumb"
              data-page-id={page.pageId}
              data-page-revision={page.meta.pageRevision}
              data-stroke-count={page.strokes.length}
              data-has-image={String(page.image !== null)}
            >
              {page.image ? (
                <img src={page.image.objectUrl} alt="" className="deck-thumb-image" />
              ) : (
                <span className="deck-thumb-image deck-thumb-waiting">Waiting</span>
              )}
              <span>
                {index + 1}/{pages.length}
              </span>
              {receipt && <span className="muted-text">{receipt}</span>}
            </button>
          );
        })}
      </div>

      {presenterIndex >= 0 && presenterPageId !== viewedPageId && (
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          onClick={() => onSelect(presenterPageId!)}
          data-testid="follow-presenter-button"
        >
          Follow presenter to page {presenterIndex + 1}
        </button>
      )}

      {viewed && !viewed.image && (
        <div className="feedback" role="status" data-testid="deck-page-missing">
          <p>Page {viewedIndex + 1} has not arrived yet. Your other pages still work.</p>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => onRequestMissing(viewed.pageId)}
            data-testid="request-missing-page-button"
          >
            Ask for this page again
          </button>
        </div>
      )}

      {viewed?.isOwn && (
        <div className="action-row" role="group" aria-label={`Manage page ${viewedIndex + 1}`}>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            aria-pressed={retakePageId === viewed.pageId}
            onClick={() => onRetake(viewed.pageId)}
            data-testid="deck-retake-button"
          >
            Retake page {viewedIndex + 1}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={ownIndex === 0}
            onClick={() => onMove(viewed.pageId, -1)}
            data-testid="deck-move-earlier-button"
          >
            Move earlier
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={ownIndex === own.length - 1}
            onClick={() => onMove(viewed.pageId, 1)}
            data-testid="deck-move-later-button"
          >
            Move later
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => {
              if (window.confirm(`Remove page ${viewedIndex + 1} and its ink for everyone?`)) {
                onRemove(viewed.pageId);
              }
            }}
            data-testid="deck-remove-button"
          >
            Remove page
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => {
              if (window.confirm('Close your deck? Your pages and their ink are removed for everyone.')) {
                onCloseDeck();
              }
            }}
            data-testid="deck-close-button"
          >
            Close my deck
          </button>
        </div>
      )}
    </section>
  );
}
