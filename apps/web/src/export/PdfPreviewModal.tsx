import { useEffect, useRef, useState } from 'react';
import type { ExportPreviewMemoryManager } from '@platform-lounge/export';
import type { DeckPageView } from '../room/useStudyRoomRtc';

export interface PdfPreviewModalProps {
  /** All approved pages in deck order. */
  readonly pages: readonly DeckPageView[];
  readonly onClose: () => void;
}

export function PdfPreviewModal({ pages, onClose }: PdfPreviewModalProps) {
  const ready = pages.filter((page) => page.image);
  const missing = pages.length - ready.length;
  const [building, setBuilding] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<readonly string[]>([]);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfByteLength, setPdfByteLength] = useState<number>(0);
  const [pageCount, setPageCount] = useState(1);

  const memoryRef = useRef<ExportPreviewMemoryManager | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBuilding(true);
    setError(null);

    void (async () => {
      try {
        // Dynamic import keeps pdf-lib out of the initial app bundle.
        const {
          ExportPreviewMemoryManager: MemoryManagerCtor,
          buildLocalDeckPdf,
          compositeApprovedPageWithInk,
        } = await import('@platform-lounge/export');
        if (cancelled) return;
        const manager = new MemoryManagerCtor();
        memoryRef.current = manager;

        // Notes can change with every key press. Build once typing pauses.
        await new Promise((resolve) => setTimeout(resolve, 200));
        const sheets = [];
        const images: Blob[] = [];
        for (const { image, meta, strokes, summary } of pages) {
          if (cancelled) return;
          if (!image) continue;
          const composited = await compositeApprovedPageWithInk({
            imageBytes: image.bytes,
            mimeType: image.mimeType,
            width: meta.width,
            height: meta.height,
            orientation: meta.orientation,
            strokes,
          });
          sheets.push({
            imageBytes: composited.bytes,
            imageMimeType: composited.mimeType,
            correction: summary.correction,
            explanation: summary.explanation,
            resolution: summary.resolution,
            followUpQuestion: summary.followUpQuestion,
            followUpAnswer: summary.followUpAnswer,
          });
          images.push(new Blob([new Uint8Array(composited.bytes)], { type: composited.mimeType }));
        }
        const pdfResult = await buildLocalDeckPdf(sheets);
        if (cancelled) return;

        const pdfCopy = new Uint8Array(pdfResult.bytes.byteLength);
        pdfCopy.set(pdfResult.bytes);
        const nextPdfUrl = manager.createObjectUrl(
          new Blob([pdfCopy.buffer], { type: 'application/pdf' })
        );

        setPreviewUrls(images.map((blob) => manager.createObjectUrl(blob)));
        setPdfUrl(nextPdfUrl);
        setPdfByteLength(pdfResult.bytes.byteLength);
        setPageCount(pdfResult.pageCount);
        setBuilding(false);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not build local PDF.');
          setBuilding(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      memoryRef.current?.revokeAll();
      memoryRef.current = null;
    };
  }, [pages]);

  const handleDownload = () => {
    if (!pdfUrl) {
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = pdfUrl;
    anchor.download =
      ready.length === 1
        ? `study-revision-rev${ready[0]!.meta.pageRevision}.pdf`
        : `study-revision-${ready.length}-pages.pdf`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const handleClose = () => {
    memoryRef.current?.revokeAll();
    onClose();
  };

  return (
    <section
      className="pdf-preview-card"
      role="dialog"
      aria-modal="false"
      aria-labelledby="pdf-preview-heading"
      data-testid="pdf-preview-modal"
    >
      <div className="panel-header">
        <h3 id="pdf-preview-heading" className="section-title">
          Local Revision PDF Preview
        </h3>
        <span className="badge badge-success" data-testid="pdf-page-count">
          {building ? 'Rendering…' : `${pageCount} ${pageCount === 1 ? 'page' : 'pages'} · ${Math.max(1, Math.round(pdfByteLength / 1024))} KB`}
        </span>
      </div>

      <div className="privacy-checklist" data-testid="pdf-privacy-checklist">
        <strong>Privacy check (local offline export):</strong> Includes only approved study pages,
        final public ink, agreed corrections, explanations, and optional follow-ups.{' '}
        <strong>
          Excludes names, raw Blind Pin guesses, room codes, invite links, secrets, and private
          drafts.
        </strong>
      </div>

      {error && (
        <div className="feedback feedback-error" role="alert">
          {error}
        </div>
      )}

      {missing > 0 && (
        <div className="feedback feedback-error" role="alert" data-testid="pdf-missing-pages">
          {missing} {missing === 1 ? 'page has' : 'pages have'} not arrived yet and{' '}
          {missing === 1 ? 'is' : 'are'} left out of this PDF.
        </div>
      )}

      {ready.map(({ pageId, summary }, index) => (
        <div key={pageId}>
          {ready.length > 1 && <h4 className="sub-heading">Page {index + 1}</h4>}
          {previewUrls[index] && (
            <div className="draft-preview-frame">
              <img
                src={previewUrls[index]}
                alt={`Study page ${index + 1} with approved public ink`}
                className="draft-preview-image"
                data-testid={index === 0 ? 'pdf-preview-image' : `pdf-preview-image-${index + 1}`}
              />
            </div>
          )}
          <dl className="pdf-summary-preview">
            <div>
              <dt>Status</dt>
              <dd>{summary.resolution === 'group-answer' ? 'Group answer' : 'Unresolved'}</dd>
            </div>
            <div>
              <dt>Agreed correction</dt>
              <dd>{summary.correction.trim() || 'No correction recorded.'}</dd>
            </div>
            <div>
              <dt>Why</dt>
              <dd>{summary.explanation.trim() || 'No explanation recorded.'}</dd>
            </div>
            {summary.followUpQuestion.trim().length > 0 && (
              <div>
                <dt>Follow-up after the pages</dt>
                <dd>{summary.followUpQuestion.trim()}</dd>
              </div>
            )}
          </dl>
        </div>
      ))}

      <div className="action-row" style={{ marginTop: '0.75rem' }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={building || !pdfUrl}
          onClick={handleDownload}
          data-testid="download-pdf-button"
        >
          Download PDF
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={handleClose}
          data-testid="close-pdf-preview-button"
        >
          Close preview
        </button>
      </div>
    </section>
  );
}
