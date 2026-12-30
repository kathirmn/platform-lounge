import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeContainRect,
  normalizedToViewport,
  type ViewportTransform,
} from '@platform-lounge/ink';
import { exportVaultDeckToPdf } from './exportVaultDeck';
import type { VaultDeckRecord } from './types';

export interface VaultDeckViewerProps {
  readonly deck: VaultDeckRecord;
  readonly onClose: () => void;
  readonly onDelete: (vaultId: string) => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

export function VaultDeckViewer({ deck, onClose, onDelete }: VaultDeckViewerProps) {
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [notesOpen, setNotesOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1040 : true
  );
  const [menuOpen, setMenuOpen] = useState(false);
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

  const handleExportOfflinePdf = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await exportVaultDeckToPdf(deck);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not export offline PDF.');
    } finally {
      setExporting(false);
    }
  };

  const handleConfirmedDelete = () => {
    setMenuOpen(false);
    if (!window.confirm('Delete this saved deck from this device?')) return;
    onDelete(deck.vaultId);
  };

  if (!currentPage) {
    return null;
  }

  return (
    <section
      className="vault-viewer-layout"
      aria-labelledby="vault-viewer-heading"
      data-testid="vault-deck-viewer"
    >
      <header className="vault-viewer-bar">
        <div className="vault-viewer-bar-left">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={onClose}
            data-testid="vault-close-viewer"
          >
            ← Back
          </button>
          <h1 id="vault-viewer-heading" className="vault-viewer-title" data-testid="vault-viewer-title">
            {deck.title}
          </h1>
          <span className="badge badge-neutral" data-testid="vault-page-indicator">
            Page {pageIndex + 1} / {deck.pages.length}
          </span>
        </div>

        <div className="vault-viewer-bar-right">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen((v) => !v)}
            data-testid="vault-toggle-notes"
          >
            {notesOpen ? 'Hide notes' : 'Notes'}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-compact"
            disabled={exporting}
            onClick={() => {
              void handleExportOfflinePdf();
            }}
            data-testid="vault-export-pdf"
          >
            {exporting ? (
              'Exporting…'
            ) : (
              <span>
                <span className="utility-desktop-only">Export </span>PDF
              </span>
            )}
          </button>
          <div className="vault-menu-wrap">
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label="More vault actions"
              onClick={() => setMenuOpen((v) => !v)}
              data-testid="vault-more-menu"
            >
              ⋯
            </button>
            {menuOpen && (
              <div className="vault-overflow-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="btn btn-danger btn-compact"
                  onClick={handleConfirmedDelete}
                  data-testid="vault-delete-active"
                >
                  Delete deck
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className={`vault-viewer-body${notesOpen ? ' with-notes' : ''}`}>
        <div ref={stageRef} className="vault-viewer-stage">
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
          {exportError && (
            <div className="feedback feedback-error vault-export-error" role="alert">
              {exportError}
            </div>
          )}
        </div>

        {notesOpen && (
          <aside className="vault-viewer-notes" aria-label="Corrections and follow-up" data-testid="vault-page-notes">
            <div className="vault-notes-header">
              <strong>Notes</strong>
              <span
                className={`badge ${currentPage.status === 'group-answer' ? 'badge-success' : 'badge-warning'}`}
                data-testid="vault-page-status"
              >
                {currentPage.status === 'group-answer' ? 'Group answer' : 'Unresolved'}
              </span>
            </div>
            <dl className="pdf-summary-preview">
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
            </dl>
          </aside>
        )}
      </div>

      <footer className="vault-viewer-footer">
        <div className="vault-scrubber-group">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={pageIndex === 0}
            onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
            data-testid="vault-prev-page"
          >
            Prev
          </button>
          <input
            type="range"
            min={1}
            max={Math.max(1, deck.pages.length)}
            value={pageIndex + 1}
            aria-label="Page scrubber"
            onChange={(e) => setPageIndex(Number(e.target.value) - 1)}
          />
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

        <div className="vault-zoom-group">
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
      </footer>
    </section>
  );
}

export default VaultDeckViewer;
