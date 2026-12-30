import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeContainRect,
  normalizedToViewport,
  viewportToNormalized,
  type InkStroke,
  type InkTool,
  type Point2D,
  type RemotePointerState,
  type SharedPageMeta,
  type ViewportTransform,
} from '@platform-lounge/ink';

const POINTER_TTL_MS = 1800;

export interface RevealedPinMarker {
  readonly label: string;
  readonly color: string;
  readonly point: Point2D;
}

export interface StudyCanvasProps {
  readonly page: SharedPageMeta;
  readonly imageUrl: string;
  readonly strokes: readonly InkStroke[];
  readonly remotePointers: readonly RemotePointerState[];
  readonly authorPeerId: string;
  readonly mode?: 'room' | 'sketch-pad';
  readonly inkLocked?: boolean;
  readonly blindPinDraftPoint?: Point2D | null;
  readonly onPlaceBlindPin?: (pt: Point2D) => void;
  readonly revealedPins?: readonly RevealedPinMarker[];
  readonly tool?: InkTool;
  readonly onToolChange?: (tool: InkTool) => void;
  readonly onCommitStroke: (stroke: InkStroke) => void;
  readonly onUndo: (strokeId?: string) => void;
  readonly onPointerMove: (x: number, y: number) => void;
  readonly onPointerClear: () => void;
}

const COLOR_SWATCHES = [
  { label: 'Blue', value: '#1d4ed8' },
  { label: 'Red', value: '#dc2626' },
  { label: 'Green', value: '#15803d' },
  { label: 'Ink', value: '#111827' },
] as const;

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const POINTER_THROTTLE_MS = 40;

function makeStrokeId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `stk_${hex}`;
}

function clampZoomValue(value: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value * 100) / 100));
}

export function StudyCanvas({
  page,
  imageUrl,
  strokes,
  remotePointers,
  authorPeerId,
  mode = 'room',
  inkLocked = false,
  blindPinDraftPoint = null,
  onPlaceBlindPin,
  revealedPins = [],
  tool: controlledTool,
  onToolChange,
  onCommitStroke,
  onUndo,
  onPointerMove,
  onPointerClear,
}: StudyCanvasProps) {
  const [internalTool, setInternalTool] = useState<InkTool>('pen');
  const tool = controlledTool ?? internalTool;
  const setTool = useCallback(
    (next: InkTool) => {
      if (onToolChange) {
        onToolChange(next);
      } else {
        setInternalTool(next);
      }
    },
    [onToolChange]
  );
  const [color, setColor] = useState<string>(COLOR_SWATCHES[0].value);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [panMode, setPanMode] = useState<boolean>(false);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 480,
  });
  const [imageReadyNonce, setImageReadyNonce] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  // The draft tray disappears on publish. Bring the new drawing surface into
  // view once, without moving it during edits, strip resizing or zoom changes.
  useEffect(() => {
    const stage = stageRef.current;
    if (mode !== 'room' || !stage) return;
    const bounds = stage.getBoundingClientRect();
    if (bounds.top < 0 || bounds.bottom > window.innerHeight - 70) {
      stage.scrollIntoView({ block: 'center', behavior: 'instant' });
    }
  }, [mode]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const drawingPointerIdRef = useRef<number | null>(null);
  const draftPointsRef = useRef<Point2D[]>([]);
  const panStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const pinchStartRef = useRef<{
    startDist: number;
    startZoom: number;
    startMidX: number;
    startMidY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const lastPointerSentRef = useRef<number>(0);

  // Reset pan/zoom when a new page revision arrives.
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    draftPointsRef.current = [];
    drawingPointerIdRef.current = null;
    activePointersRef.current.clear();
    pinchStartRef.current = null;
    panStartRef.current = null;
  }, [page.pageId, page.pageRevision]);

  // Load current page image for canvas rendering.
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      imageRef.current = img;
      setImageReadyNonce((n) => n + 1);
    };
    img.src = imageUrl;
    return () => {
      img.onload = null;
    };
  }, [imageUrl]);

  // Observe container resize (including portrait <-> landscape phone rotation).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) {
      return;
    }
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
      const observer = new ResizeObserver(updateSize);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  const transform: ViewportTransform = useMemo(
    () => ({
      viewportWidth: viewportSize.width,
      viewportHeight: viewportSize.height,
      imageWidth: page.width,
      imageHeight: page.height,
      zoom,
      panX: pan.x,
      panY: pan.y,
      rotation: page.orientation,
    }),
    [viewportSize.width, viewportSize.height, page.width, page.height, page.orientation, zoom, pan.x, pan.y]
  );

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const targetW = Math.max(1, Math.round(viewportSize.width * dpr));
    const targetH = Math.max(1, Math.round(viewportSize.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, viewportSize.width, viewportSize.height);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, viewportSize.width, viewportSize.height);

    const contain = computeContainRect(
      viewportSize.width,
      viewportSize.height,
      page.width,
      page.height
    );

    // Draw underlying shared page image transformed by local pan/zoom/rotation.
    const img = imageRef.current;
    if (img) {
      ctx.save();
      const cx = viewportSize.width / 2 + pan.x;
      const cy = viewportSize.height / 2 + pan.y;
      ctx.translate(cx, cy);
      ctx.scale(zoom, zoom);
      if (page.orientation !== 0) {
        ctx.rotate((page.orientation * Math.PI) / 180);
      }
      ctx.drawImage(
        img,
        -contain.width / 2,
        -contain.height / 2,
        contain.width,
        contain.height
      );
      ctx.restore();
    }

    const drawStroke = (
      points: readonly Point2D[],
      strokeTool: 'pen' | 'highlighter',
      strokeColor: string,
      widthNorm: number
    ) => {
      if (points.length === 0) {
        return;
      }
      ctx.save();
      ctx.strokeStyle = strokeColor;
      ctx.fillStyle = strokeColor;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = strokeTool === 'highlighter' ? 0.35 : 1;
      const pxWidth = Math.max(
        strokeTool === 'highlighter' ? 6 : 2,
        widthNorm * contain.width * zoom
      );
      ctx.lineWidth = pxWidth;

      if (points.length === 1) {
        const p = points[0];
        if (p) {
          const v = normalizedToViewport(p.x, p.y, transform);
          ctx.beginPath();
          ctx.arc(v.x, v.y, pxWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        return;
      }

      ctx.beginPath();
      points.forEach((pt, idx) => {
        const v = normalizedToViewport(pt.x, pt.y, transform);
        if (idx === 0) {
          ctx.moveTo(v.x, v.y);
        } else {
          ctx.lineTo(v.x, v.y);
        }
      });
      ctx.stroke();
      ctx.restore();
    };

    for (const stroke of strokes) {
      drawStroke(stroke.points, stroke.tool, stroke.color, stroke.widthNorm);
    }

    if (draftPointsRef.current.length > 0 && (tool === 'pen' || tool === 'highlighter')) {
      const draftWidthRatio = tool === 'highlighter' ? 0.024 : 0.006;
      drawStroke(draftPointsRef.current, tool, color, draftWidthRatio);
    }

    // Draw fading remote pointers with nickname pills.
    const now = Date.now();
    for (const ptr of remotePointers) {
      const age = now - ptr.updatedAt;
      if (age > POINTER_TTL_MS) {
        continue;
      }
      const alpha = Math.max(0.15, 1 - age / POINTER_TTL_MS);
      const pos = normalizedToViewport(ptr.x, ptr.y, transform);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = '600 12px system-ui, -apple-system, sans-serif';
      const label = ptr.nickname;
      const metrics = ctx.measureText(label);
      const padX = 6;
      const boxW = metrics.width + padX * 2;
      const boxH = 20;
      const boxX = Math.min(viewportSize.width - boxW - 4, pos.x + 10);
      const boxY = Math.max(4, pos.y - 24);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(boxX, boxY, boxW, boxH);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, boxX + padX, boxY + 14);
      ctx.restore();
    }

    // Draw local private Blind Pin (strictly local until reveal).
    if (blindPinDraftPoint) {
      const pos = normalizedToViewport(blindPinDraftPoint.x, blindPinDraftPoint.y, transform);
      ctx.save();
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 10px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', pos.x, pos.y);
      ctx.restore();
    }

    // Draw revealed Blind Pin markers side-by-side (numbered & color-coded).
    for (const marker of revealedPins) {
      const pos = normalizedToViewport(marker.point.x, marker.point.y, transform);
      ctx.save();
      ctx.fillStyle = marker.color;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 10px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(marker.label, pos.x, pos.y);
      ctx.restore();
    }

    ctx.restore();
  }, [
    blindPinDraftPoint,
    color,
    page.height,
    page.orientation,
    page.width,
    pan.x,
    pan.y,
    remotePointers,
    revealedPins,
    strokes,
    tool,
    transform,
    viewportSize.height,
    viewportSize.width,
    zoom,
  ]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas, imageReadyNonce]);

  const getLocalCoords = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const emitPointerThrottled = (pt: Point2D) => {
    const now = Date.now();
    if (now - lastPointerSentRef.current >= POINTER_THROTTLE_MS) {
      lastPointerSentRef.current = now;
      onPointerMove(pt.x, pt.y);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic pointer events in tests may not support capture.
    }

    const local = getLocalCoords(e);
    activePointersRef.current.set(e.pointerId, local);

    // Two-finger gesture: cancel any in-progress 1-finger stroke immediately (zero stray marks).
    if (activePointersRef.current.size >= 2) {
      drawingPointerIdRef.current = null;
      draftPointsRef.current = [];
      panStartRef.current = null;
      renderCanvas();

      const pts = Array.from(activePointersRef.current.values());
      const p0 = pts[0];
      const p1 = pts[1];
      if (p0 && p1) {
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        pinchStartRef.current = {
          startDist: Math.max(1, dist),
          startZoom: zoom,
          startMidX: (p0.x + p1.x) / 2,
          startMidY: (p0.y + p1.y) / 2,
          origPanX: pan.x,
          origPanY: pan.y,
        };
      }
      return;
    }

    if (panMode) {
      panStartRef.current = {
        pointerId: e.pointerId,
        startX: local.x,
        startY: local.y,
        origPanX: pan.x,
        origPanY: pan.y,
      };
      return;
    }

    const norm = viewportToNormalized(local.x, local.y, transform);
    if (!norm) {
      return;
    }

    // Blind Pin collecting mode: public drawing is locked; taps place private local pin only.
    if (inkLocked) {
      onPlaceBlindPin?.(norm);
      return;
    }

    if (tool === 'pointer') {
      emitPointerThrottled(norm);
      return;
    }

    drawingPointerIdRef.current = e.pointerId;
    draftPointsRef.current = [norm];
    renderCanvas();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const local = getLocalCoords(e);
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, local);
    }

    if (activePointersRef.current.size >= 2 && pinchStartRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const p0 = pts[0];
      const p1 = pts[1];
      if (p0 && p1) {
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const midX = (p0.x + p1.x) / 2;
        const midY = (p0.y + p1.y) / 2;
        const nextZoom = clampZoomValue(
          pinchStartRef.current.startZoom * (dist / pinchStartRef.current.startDist)
        );
        setZoom(nextZoom);
        setPan({
          x: pinchStartRef.current.origPanX + (midX - pinchStartRef.current.startMidX),
          y: pinchStartRef.current.origPanY + (midY - pinchStartRef.current.startMidY),
        });
      }
      return;
    }

    if (panStartRef.current && panStartRef.current.pointerId === e.pointerId) {
      setPan({
        x: panStartRef.current.origPanX + (local.x - panStartRef.current.startX),
        y: panStartRef.current.origPanY + (local.y - panStartRef.current.startY),
      });
      return;
    }

    if (tool === 'pointer' && activePointersRef.current.has(e.pointerId)) {
      const norm = viewportToNormalized(local.x, local.y, transform);
      if (norm) {
        emitPointerThrottled(norm);
      }
      return;
    }

    if (drawingPointerIdRef.current !== e.pointerId) {
      return;
    }

    const norm = viewportToNormalized(local.x, local.y, transform);
    if (!norm) {
      return;
    }
    const prev = draftPointsRef.current[draftPointsRef.current.length - 1];
    if (!prev || Math.hypot(norm.x - prev.x, norm.y - prev.y) >= 0.001) {
      draftPointsRef.current.push(norm);
      renderCanvas();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (panStartRef.current?.pointerId === e.pointerId) {
      panStartRef.current = null;
    }

    if (tool === 'pointer') {
      onPointerClear();
    }

    if (drawingPointerIdRef.current === e.pointerId) {
      const committedPoints = draftPointsRef.current;
      drawingPointerIdRef.current = null;
      draftPointsRef.current = [];
      if (committedPoints.length > 0 && (tool === 'pen' || tool === 'highlighter')) {
        onCommitStroke({
          strokeId: makeStrokeId(),
          authorPeerId,
          tool,
          color,
          widthNorm: tool === 'highlighter' ? 0.024 : 0.006,
          points: committedPoints,
          createdAt: Date.now(),
        });
      }
      renderCanvas();
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (panStartRef.current?.pointerId === e.pointerId) {
      panStartRef.current = null;
    }
    // Discard interrupted stroke cleanly.
    if (drawingPointerIdRef.current === e.pointerId) {
      drawingPointerIdRef.current = null;
      draftPointsRef.current = [];
      renderCanvas();
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setZoom((prev) => clampZoomValue(prev + delta));
  };

  const handleZoomIn = () => setZoom((prev) => clampZoomValue(prev + 0.5));
  const handleZoomOut = () => setZoom((prev) => clampZoomValue(prev - 0.5));
  const handleZoomReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const myLatestStroke = [...strokes].reverse().find((s) => s.authorPeerId === authorPeerId);
  const lastStroke = strokes[strokes.length - 1];
  const lastFirstPoint = lastStroke?.points[0];

  return (
    <section
      className="study-canvas-panel"
      aria-labelledby="study-canvas-heading"
      data-testid={mode === 'sketch-pad' ? 'companion-sketch-canvas-panel' : 'study-canvas-panel'}
    >
      <div className="panel-header">
        <h2 id="study-canvas-heading" className="section-title">
          {mode === 'sketch-pad' ? 'Phone Sketch Pad' : 'Shared study canvas'}
        </h2>
        <div className="canvas-meta-badges">
          <span
            className={`badge ${inkLocked ? 'badge-warning' : 'badge-success'}`}
            data-testid="study-canvas-live-badge"
          >
            {inkLocked ? `Public ink paused · rev ${page.pageRevision}` : `Live shared ink · rev ${page.pageRevision}`}
          </span>
          <span className="badge badge-neutral" data-testid="study-canvas-stroke-count">
            {strokes.length} {strokes.length === 1 ? 'stroke' : 'strokes'}
          </span>
        </div>
      </div>

      <div className="canvas-toolbar" role="toolbar" aria-label="Study ink tools">
        <div className="canvas-tool-group">
          <button
            type="button"
            className={`btn btn-compact ${tool === 'pointer' && !panMode ? 'btn-primary' : 'btn-secondary'}`}
            disabled={inkLocked}
            onClick={() => {
              setPanMode(false);
              setTool('pointer');
            }}
            data-testid="tool-pointer"
          >
            Pointer
          </button>
          <button
            type="button"
            className={`btn btn-compact ${tool === 'pen' && !panMode ? 'btn-primary' : 'btn-secondary'}`}
            disabled={inkLocked}
            onClick={() => {
              setPanMode(false);
              setTool('pen');
            }}
            data-testid="tool-pen"
          >
            Pen
          </button>
          <button
            type="button"
            className={`btn btn-compact ${tool === 'highlighter' && !panMode ? 'btn-primary' : 'btn-secondary'}`}
            disabled={inkLocked}
            onClick={() => {
              setPanMode(false);
              setTool('highlighter');
            }}
            data-testid="tool-highlighter"
          >
            Highlighter
          </button>
          <button
            type="button"
            className={`btn btn-compact ${panMode ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setPanMode((prev) => !prev)}
            data-testid="tool-pan"
          >
            {panMode ? 'Pan: ON' : 'Pan'}
          </button>
        </div>

        <div className="canvas-color-group" role="group" aria-label="Ink colors">
          {COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch.value}
              type="button"
              className={`color-swatch ${color === swatch.value ? 'color-swatch-active' : ''}`}
              style={{ backgroundColor: swatch.value }}
              aria-label={`${swatch.label} ink`}
              disabled={inkLocked}
              onClick={() => setColor(swatch.value)}
              data-testid={`ink-color-${swatch.label.toLowerCase()}`}
            />
          ))}
        </div>

        <div className="canvas-tool-group">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={inkLocked || !myLatestStroke}
            onClick={() => onUndo(myLatestStroke?.strokeId)}
            data-testid="ink-undo-button"
          >
            Undo
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={zoom <= MIN_ZOOM}
            onClick={handleZoomOut}
            data-testid="canvas-zoom-out"
          >
            −
          </button>
          <span className="zoom-readout" data-testid="canvas-zoom-readout">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            disabled={zoom >= MAX_ZOOM}
            onClick={handleZoomIn}
            data-testid="canvas-zoom-in"
          >
            +
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={handleZoomReset}
            data-testid="canvas-zoom-reset"
          >
            Reset
          </button>
        </div>
      </div>

      <div ref={stageRef} className="study-canvas-stage">
        <canvas
          ref={canvasRef}
          className="study-canvas-el"
          style={{ touchAction: 'none' }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onWheel={handleWheel}
          data-testid="study-canvas"
          data-ink-locked={String(inkLocked)}
          data-zoom={zoom.toFixed(2)}
          data-pan-x={pan.x.toFixed(1)}
          data-pan-y={pan.y.toFixed(1)}
          data-page-id={page.pageId}
          data-page-revision={page.pageRevision}
          data-stroke-count={strokes.length}
          data-last-stroke-author={lastStroke?.authorPeerId ?? ''}
          data-last-stroke-first-point={
            lastFirstPoint ? `${lastFirstPoint.x.toFixed(4)},${lastFirstPoint.y.toFixed(4)}` : ''
          }
          data-remote-pointer-count={remotePointers.length}
        />
      </div>

      <p className="muted-text" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
        {mode === 'sketch-pad'
          ? '1 finger draws live ink · 2 fingers pinch-zoom & pan without stray marks.'
          : 'Independent local zoom & pan · strokes stay locked to the exact page symbols for everyone.'}
      </p>
    </section>
  );
}
