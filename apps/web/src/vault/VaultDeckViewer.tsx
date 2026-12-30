import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeContainRect,
  normalizedToViewport,
  type ViewportTransform,
} from '@platform-lounge/ink';
import type { VaultDeckRecord } from './types';

export interface VaultDeckViewerProps {
  readonly exportNow?: boolean;
  readonly deck: VaultDeckRecord;
  readonly onClose: () => void;
  readonly onDelete: (vaultId: string) => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Could not read saved page image.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read saved page image.'));
    reader.readAsArrayBuffer(blob);
  });
}

export function VaultDeckViewer({ deck, onClose, onDelete, exportNow }: VaultDeckViewerProps) {
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [showFollowUpAnswer, setShowFollowUpAnswer] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 640, height: 480 });
  const [imageNonce, setImageNonce] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const panStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  const currentPage = deck.pages[pageIndex] ?? deck.pages[0] ?? null;

  // Create and deterministically revoke Object URL for the current page image.
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!currentPage) {
      setImageUrl(null);
      return;
    }
    const url = URL.createObjectURL(currentPage.imageBlob);
    setImageUrl(url);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setShowFollowUpAnswer(false);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [currentPage]);

  useEffect(() => {
    if (!imageUrl) {
      imageRef.current = null;
      return;
    }
    const img = new Image();
    img.onload = () => {
      imageRef.current = img;
      setImageNonce((n) => n + 1);
    };
    img.src = imageUrl;
    return () => {
      img.onload = null;
    };
  }, [imageUrl]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      setViewportSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
    };
    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateSize);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  const transform: ViewportTransform | null = useMemo(() => {
    if (!currentPage) return null;
    return {
      viewportWidth: viewportSize.width,
      viewportHeight: viewportSize.height,
      imageWidth: currentPage.width,
      imageHeight: currentPage.height,
      zoom,
      panX: pan.x,
      panY: pan.y,
      rotation: currentPage.orientation,
    };
  }, [currentPage, pan.x, pan.y, viewportSize.height, viewportSize.width, zoom]);

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !currentPage || !transform) return;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const targetW = Math.max(1, Math.round(viewportSize.width * dpr));
    const targetH = Math.max(1, Math.round(viewportSize.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, viewportSize.width, viewportSize.height);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, viewportSize.width, viewportSize.height);

    const contain = computeContainRect(
      viewportSize.width,
      viewportSize.height,
      currentPage.width,
      currentPage.height
    );

    const img = imageRef.current;
    if (img) {
      ctx.save();
      ctx.translate(viewportSize.width / 2 + pan.x, viewportSize.height / 2 + pan.y);
      ctx.scale(zoom, zoom);
      if (currentPage.orientation !== 0) {
        ctx.rotate((currentPage.orientation * Math.PI) / 180);
      }
      ctx.drawImage(img, -contain.width / 2, -contain.height / 2, contain.width, contain.height);
      ctx.restore();
    }

    for (const stroke of currentPage.strokes) {
      if (stroke.points.length === 0) continue;
      ctx.save();
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.35 : 1;
      const pxWidth = Math.max(
        stroke.tool === 'highlighter' ? 6 : 2,
        stroke.widthNorm * contain.width * zoom
      );
      ctx.lineWidth = pxWidth;

      if (stroke.points.length === 1) {
        const pt = stroke.points[0];
        if (pt) {
          const v = normalizedToViewport(pt.x, pt.y, transform);
          ctx.beginPath();
          ctx.arc(v.x, v.y, pxWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        continue;
      }

      ctx.beginPath();
      stroke.points.forEach((pt, idx) => {
        const v = normalizedToViewport(pt.x, pt.y, transform);
        if (idx === 0) ctx.moveTo(v.x, v.y);
        else ctx.lineTo(v.x, v.y);
      });
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }, [currentPage, pan.x, pan.y, transform, viewportSize.height, viewportSize.width, zoom]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas, imageNonce]);

  const started = useRef(false);
  useEffect(() => {
    if (exportNow && !started.current) {
      started.current = true;
      void handleExportOfflinePdf();
    }
  });

  const handleExportOfflinePdf = async () => {
    setExporting(true);
    setExportError(null);
    let downloadUrl: string | null = null;
    try {
      // Dynamic import keeps pdf-lib out of the initial bundle and works 100% offline.
      const { buildLocalDeckPdf, compositeApprovedPageWithInk } = await import(
        '@platform-lounge/export'
      );
      const sheets = [];
      for (const page of deck.pages) {
        const bytes = await blobToUint8Array(page.imageBlob);
        const composited = await compositeApprovedPageWithInk({
          imageBytes: bytes,
          mimeType: page.mimeType,
          width: page.width,
          height: page.height,
          orientation: page.orientation,
          strokes: page.strokes.map((s) => ({
            ...s,
            authorPeerId: 'vault',
            createdAt: 0,
          })),
        });
        sheets.push({
          imageBytes: composited.bytes,
          imageMimeType: composited.mimeType,
          correction: page.correction,
          explanation: page.explanation,
          resolution: page.status,
          followUpQuestion: page.followUpQuestion ?? '',
          followUpAnswer: page.followUpAnswer ?? '',
        });
      }
      const pdfResult = await buildLocalDeckPdf(sheets);
      const pdfCopy = new Uint8Array(pdfResult.bytes.byteLength);
      pdfCopy.set(pdfResult.bytes);
      downloadUrl = URL.createObjectURL(new Blob([pdfCopy.buffer], { type: 'application/pdf' }));
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      anchor.download = `study-vault-${deck.pageCount}-pages.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not export offline PDF.');
    } finally {
      if (downloadUrl) {
        const toRevoke = downloadUrl;
        setTimeout(() => URL.revokeObjectURL(toRevoke), 1000);
      }
      setExporting(false);
    }
  };

  if (!currentPage) {
    return null;
  }

  return (
    <section
      className="vault-viewer-card"
      aria-labelledby="vault-viewer-heading"
      data-testid="vault-deck-viewer"
    >
      <div className="panel-header">
        <div>
          <p className="eyebrow">Offline • {deck.pageCount} pages</p>
          <h2 id="vault-viewer-heading" className="section-title" data-testid="vault-viewer-title">
            {deck.title}
          </h2>
        </div>
        <div className="canvas-meta-badges">
          <span className="badge badge-neutral" data-testid="vault-page-indicator">
            Page {pageIndex + 1} of {deck.pages.length}
          </span>
          <span
            className={`badge ${currentPage.status === 'group-answer' ? 'badge-success' : 'badge-warning'}`}
            data-testid="vault-page-status"
          >
            {currentPage.status === 'group-answer' ? 'Group answer' : 'Unresolved'}
          </span>
        </div>
      </div>

      <div className="canvas-toolbar">
        <input type="range" min={1} max={deck.pageCount} value={pageIndex+1} aria-label="Page"
          onChange={e => setPageIndex(Number(e.target.value)-1)}/>
        <div className="canvas-tool-group">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={pageIndex === 0}
            onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
            data-testid="vault-prev-page"
          >
            Previous
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={pageIndex >= deck.pages.length - 1}
            onClick={() => setPageIndex((i) => Math.min(deck.pages.length - 1, i + 1))}
            data-testid="vault-next-page"
          >
            Next
          </button>
        </div>

        <div className="canvas-tool-group">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - 0.5) * 100) / 100))}
            data-testid="vault-zoom-out"
          >
            −
          </button>
          <span className="zoom-readout" data-testid="vault-zoom-readout">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + 0.5) * 100) / 100))}
            data-testid="vault-zoom-in"
          >
            +
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            Reset
          </button>
        </div>
      </div>

      <div ref={stageRef} className="study-canvas-stage">
        <canvas
          ref={canvasRef}
          className="study-canvas-el"
          style={{ touchAction: 'none', cursor: 'grab' }}
          onPointerDown={(e) => {
            panStartRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              origPanX: pan.x,
              origPanY: pan.y,
            };
          }}
          onPointerMove={(e) => {
            if (panStartRef.current?.pointerId === e.pointerId) {
              setPan({
                x: panStartRef.current.origPanX + (e.clientX - panStartRef.current.startX),
                y: panStartRef.current.origPanY + (e.clientY - panStartRef.current.startY),
              });
            }
          }}
          onPointerUp={(e) => {
            if (panStartRef.current?.pointerId === e.pointerId) {
              panStartRef.current = null;
            }
          }}
          data-testid="vault-viewer-canvas"
          data-stroke-count={currentPage.strokes.length}
        />
      </div>

      <details open className="vault-notes"><summary>Corrections and follow-up</summary>
      <dl className="pdf-summary-preview" data-testid="vault-page-notes">
        <div>
          <dt>Agreed correction</dt>
          <dd data-testid="vault-page-correction">
            {currentPage.correction || 'No correction recorded.'}
          </dd>
        </div>
        <div>
          <dt>Why</dt>
          <dd data-testid="vault-page-explanation">
            {currentPage.explanation || 'No explanation recorded.'}
          </dd>
        </div>
        {currentPage.followUpQuestion && (
          <div>
            <dt>Follow-up check problem</dt>
            <dd>
              <div>{currentPage.followUpQuestion}</div>
              {currentPage.followUpAnswer && (
                <div style={{ marginTop: '0.35rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-compact"
                    onClick={() => setShowFollowUpAnswer((v) => !v)}
                    data-testid="vault-toggle-answer"
                  >
                    {showFollowUpAnswer ? 'Hide answer' : 'Show answer'}
                  </button>
                  {showFollowUpAnswer && (
                    <p style={{ marginTop: '0.35rem' }} data-testid="vault-followup-answer">
                      {currentPage.followUpAnswer}
                    </p>
                  )}
                </div>
              )}
            </dd>
          </div>
        )}
      </dl></details>

      {exportError && (
        <div className="feedback feedback-error" role="alert">
          {exportError}
        </div>
      )}

      <div className="action-row" style={{ marginTop: '0.85rem' }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={exporting}
          onClick={() => {
            void handleExportOfflinePdf();
          }}
          data-testid="vault-export-pdf"
        >
          {exporting ? 'Exporting PDF…' : 'Export PDF'}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onDelete(deck.vaultId)}
          data-testid="vault-delete-active"
        >
          Delete deck
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onClose}
          data-testid="vault-close-viewer"
        >
          ← Back to Lounge
        </button>
      </div>
    </section>
  );
}

export default VaultDeckViewer;
