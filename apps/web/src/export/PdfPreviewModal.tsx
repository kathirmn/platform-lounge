import { useEffect, useRef, useState } from 'react';
import {
  ExportPreviewMemoryManager,
  buildLocalRevisionPdf,
  compositeApprovedPageWithInk,
} from '@platform-lounge/export';
import type { InkStroke, PageCorrectionSummary } from '@platform-lounge/ink';
import type { ActiveSharedPageView } from '../room/useStudyRoomRtc';

export interface PdfPreviewModalProps {
  readonly page: ActiveSharedPageView;
  readonly strokes: readonly InkStroke[];
  readonly summary: PageCorrectionSummary;
  readonly onClose: () => void;
}

export function PdfPreviewModal({
  page,
  strokes,
  summary,
  onClose,
}: PdfPreviewModalProps) {
  const [building, setBuilding] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [previewImgUrl, setPreviewImgUrl] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfByteLength, setPdfByteLength] = useState<number>(0);
  const [pageCount, setPageCount] = useState<1 | 2>(1);

  const memoryRef = useRef<ExportPreviewMemoryManager | null>(null);

  useEffect(() => {
    let cancelled = false;
    const manager = new ExportPreviewMemoryManager();
    memoryRef.current = manager;
    setBuilding(true);
    setError(null);

    void (async () => {
      try {
        const composited = await compositeApprovedPageWithInk({
          imageBytes: page.bytes,
          mimeType: page.mimeType,
          width: page.meta.width,
          height: page.meta.height,
          orientation: page.meta.orientation,
          strokes,
        });

        const pdfResult = await buildLocalRevisionPdf({
          imageBytes: composited.bytes,
          imageMimeType: composited.mimeType,
          correction: summary.correction,
          explanation: summary.explanation,
          resolution: summary.resolution,
          followUpQuestion: summary.followUpQuestion,
          followUpAnswer: summary.followUpAnswer,
        });

        if (cancelled) {
          manager.revokeAll();
          return;
        }

        const imgCopy = new Uint8Array(composited.bytes.byteLength);
        imgCopy.set(composited.bytes);
        const imgUrl = manager.createObjectUrl(
          new Blob([imgCopy.buffer], { type: composited.mimeType })
        );

        const pdfCopy = new Uint8Array(pdfResult.bytes.byteLength);
        pdfCopy.set(pdfResult.bytes);
        const nextPdfUrl = manager.createObjectUrl(
          new Blob([pdfCopy.buffer], { type: 'application/pdf' })
        );

        setPreviewImgUrl(imgUrl);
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
      manager.revokeAll();
      if (memoryRef.current === manager) {
        memoryRef.current = null;
      }
    };
  }, [page, strokes, summary]);

  const handleDownload = () => {
    if (!pdfUrl) {
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = pdfUrl;
    anchor.download = `study-revision-rev${page.meta.pageRevision}.pdf`;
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
        <strong>Privacy check (local offline export):</strong> Includes only the approved study page,
        final public ink, agreed correction, explanation, and optional follow-up.{' '}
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

      {previewImgUrl && (
        <div className="draft-preview-frame">
          <img
            src={previewImgUrl}
            alt="Composited study page with approved public ink"
            className="draft-preview-image"
            data-testid="pdf-preview-image"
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
            <dt>Page 2 follow-up</dt>
            <dd>{summary.followUpQuestion.trim()}</dd>
          </div>
        )}
      </dl>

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
