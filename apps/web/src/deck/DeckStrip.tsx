import { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Camera, Ellipsis, FolderX, Trash2 } from 'lucide-react';
import type { DeckPageView, OutboundTransferView } from '../room/useStudyRoomRtc';
import { IconButton, Row, RowGroup, Sheet } from '../ui/kit';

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
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const own = pages.filter((page) => page.isOwn);
  const ownIndex = own.findIndex((page) => page.pageId === viewedPageId);

  return (
    <section className="pages" aria-labelledby="deck-heading" data-testid="deck-strip">
      <div className="sr-only">
        <h2 id="deck-heading" className="section-title">
          Study pages
        </h2>
        <span className="badge badge-neutral" data-testid="deck-position">
          {viewedIndex + 1}/{pages.length}
        </span>
      </div>

      <div className="pages-list">
        {pages.map((page, index) => {
          const receipt = page.isOwn
            ? receiptText(transfers.find((transfer) => transfer.key === page.key))
            : null;
          return (
            <button
              key={page.pageId}
              type="button"
              className={`page${page.pageId === viewedPageId ? ' page-on' : ''}`}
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
                <img src={page.image.objectUrl} alt="" />
              ) : (
                <span className="page-waiting">Waiting</span>
              )}
              <span className="page-number">{index + 1}</span>
              {receipt && <span className="sr-only">{receipt}</span>}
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
        <IconButton
          icon={Ellipsis}
          label={`Page ${viewedIndex + 1} options`}
          aria-haspopup="dialog"
          aria-expanded={optionsOpen}
          buttonRef={optionsButton}
          onClick={() => setOptionsOpen((v) => !v)}
          data-testid="deck-page-options"
        />
      )}
      {viewed?.isOwn && optionsOpen && (
        <Sheet
          title={`Page ${viewedIndex + 1}`}
          anchor={optionsButton}
          onClose={() => setOptionsOpen(false)}
        >
          <RowGroup>
            <Row
              icon={Camera}
              label="Retake photo"
              value={retakePageId === viewed.pageId ? 'Waiting for photo' : undefined}
              onClick={() => {
                setOptionsOpen(false);
                onRetake(viewed.pageId);
              }}
              data-testid="deck-retake-button"
            />
            <Row
              icon={ArrowLeft}
              label="Move earlier"
              disabled={ownIndex === 0}
              onClick={() => onMove(viewed.pageId, -1)}
              data-testid="deck-move-earlier-button"
            />
            <Row
              icon={ArrowRight}
              label="Move later"
              disabled={ownIndex === own.length - 1}
              onClick={() => onMove(viewed.pageId, 1)}
              data-testid="deck-move-later-button"
            />
          </RowGroup>
          <RowGroup>
            <Row
              icon={Trash2}
              label="Remove page"
              danger
              onClick={() => {
                if (window.confirm(`Remove page ${viewedIndex + 1} and its ink for everyone?`)) {
                  setOptionsOpen(false);
                  onRemove(viewed.pageId);
                }
              }}
              data-testid="deck-remove-button"
            />
            <Row
              icon={FolderX}
              label="Remove all my pages"
              danger
              onClick={() => {
                if (window.confirm('Close your deck? Your pages and their ink are removed for everyone.')) {
                  setOptionsOpen(false);
                  onCloseDeck();
                }
              }}
              data-testid="deck-close-button"
            />
          </RowGroup>
        </Sheet>
      )}
    </section>
  );
}
