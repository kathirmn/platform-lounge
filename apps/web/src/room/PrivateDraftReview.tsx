import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DraftMemoryManager,
  FULL_CROP,
  renderApprovedDerivative,
  type CropRect,
} from '@platform-lounge/camera';
import type { CameraRotationDegrees } from '@platform-lounge/protocol';

export interface PrivateDraftInput {
  readonly draftId: string;
  readonly source: 'companion-shutter' | 'companion-import' | 'single-phone-camera' | 'local-picker';
  readonly label: string;
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}

interface PrivateDraftReviewProps {
  readonly draft: PrivateDraftInput;
  readonly canShareWithRoom: boolean;
  readonly onDiscard: () => void;
  readonly onShareApproved: (approved: {
    bytes: Uint8Array;
    mimeType: 'image/jpeg' | 'image/png';
    label: string;
  }) => void;
}

const CROP_PRESETS: Array<{ id: string; label: string; crop: CropRect }> = [
  { id: 'full', label: 'Full page', crop: FULL_CROP },
  { id: 'center', label: 'Center 85%', crop: { x: 0.075, y: 0.075, width: 0.85, height: 0.85 } },
  { id: 'top', label: 'Top half', crop: { x: 0, y: 0, width: 1, height: 0.55 } },
  { id: 'bottom', label: 'Bottom half', crop: { x: 0, y: 0.45, width: 1, height: 0.55 } },
];

function formatKb(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `~${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function sourceLabel(source: PrivateDraftInput['source']): string {
  switch (source) {
    case 'companion-shutter':
      return 'Paired phone shutter';
    case 'companion-import':
      return 'Paired phone import';
    case 'single-phone-camera':
      return 'This phone camera';
    case 'local-picker':
      return 'Local photo';
  }
}

export function PrivateDraftReview({
  draft,
  canShareWithRoom,
  onDiscard,
  onShareApproved,
}: PrivateDraftReviewProps) {
  const [cropPreset, setCropPreset] = useState<string>('full');
  const [crop, setCrop] = useState<CropRect>(FULL_CROP);
  const [rotation, setRotation] = useState<CameraRotationDegrees>(0);
  const [inkBoost, setInkBoost] = useState(false);
  const [showOriginalCompare, setShowOriginalCompare] = useState(false);

  const [renderedBytes, setRenderedBytes] = useState<Uint8Array | null>(null);
  const [renderedMime, setRenderedMime] = useState<'image/jpeg' | 'image/png'>('image/jpeg');
  const [renderedDims, setRenderedDims] = useState<{ width: number; height: number } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [processing, setProcessing] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);

  const memoryRef = useRef<DraftMemoryManager | null>(null);
  if (!memoryRef.current) {
    memoryRef.current = new DraftMemoryManager();
  }

  // Create original preview URL for Original vs Ink Boost comparison; revoke on unmount/draft change.
  useEffect(() => {
    const mgr = memoryRef.current!;
    const url = mgr.createObjectUrl(draft.bytes, draft.mimeType);
    setOriginalUrl(url);
    return () => {
      mgr.revoke(url);
    };
  }, [draft]);

  // Re-render derivative whenever crop, rotation, or inkBoost changes.
  useEffect(() => {
    let cancelled = false;
    setProcessing(true);
    setRenderError(null);

    void renderApprovedDerivative(draft.bytes, draft.mimeType, {
      crop,
      rotation,
      inkBoost,
    })
      .then((result) => {
        if (cancelled) {
          return;
        }
        const mgr = memoryRef.current!;
        const nextUrl = mgr.createObjectUrl(result.bytes, result.mimeType);
        setPreviewUrl((prev) => {
          if (prev) {
            mgr.revoke(prev);
          }
          return nextUrl;
        });
        setRenderedBytes(result.bytes);
        setRenderedMime(result.mimeType);
        setRenderedDims({ width: result.width, height: result.height });
        setProcessing(false);
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        setRenderError(err instanceof Error ? err.message : 'Could not process draft image.');
        setProcessing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [draft, crop, rotation, inkBoost]);

  // Revoke all Object URLs cleanly on unmount.
  useEffect(() => {
    const mgr = memoryRef.current;
    return () => {
      mgr?.revokeAll();
    };
  }, []);

  const displayedUrl = useMemo(() => {
    if (showOriginalCompare && originalUrl) {
      return originalUrl;
    }
    return previewUrl ?? originalUrl;
  }, [showOriginalCompare, originalUrl, previewUrl]);

  const handleSelectPreset = (presetId: string, nextCrop: CropRect) => {
    setCropPreset(presetId);
    setCrop(nextCrop);
  };

  const handleRotate = () => {
    setRotation((prev) => (((prev + 90) % 360) as CameraRotationDegrees));
  };

  const handleApprove = () => {
    if (!renderedBytes) {
      return;
    }
    const baseName = draft.label.replace(/\.[^.]+$/, '');
    const approvedLabel = `${baseName}${inkBoost ? '-ink' : ''}.jpg`;
    onShareApproved({
      bytes: renderedBytes,
      mimeType: renderedMime,
      label: approvedLabel,
    });
  };

  return (
    <section
      className="draft-review-card"
      aria-labelledby="draft-review-heading"
      data-testid="private-draft-review"
    >
      <div className="panel-header">
        <h2 id="draft-review-heading" className="section-title">
          Private draft review
        </h2>
        <span className="badge badge-neutral">{sourceLabel(draft.source)}</span>
      </div>

      <div className="private-banner" data-testid="private-draft-badge">
        Private draft — classmates cannot see this yet
      </div>

      <div className="draft-preview-frame">
        {displayedUrl ? (
          <img
            src={displayedUrl}
            alt={showOriginalCompare ? 'Original private draft' : 'Processed private draft'}
            className="draft-preview-image"
            data-testid="draft-preview-image"
          />
        ) : (
          <p className="muted-text">Preparing preview…</p>
        )}
      </div>

      <div className="draft-meta-row">
        <span className="muted-text" data-testid="draft-output-size">
          {processing
            ? 'Optimizing…'
            : renderedBytes
              ? `Output: ${formatKb(renderedBytes.byteLength)}${
                  renderedDims ? ` (${renderedDims.width}×${renderedDims.height})` : ''
                } · EXIF stripped`
              : '—'}
        </span>
        {showOriginalCompare && (
          <span className="badge badge-warning" data-testid="comparing-original-badge">
            Viewing original
          </span>
        )}
      </div>

      <div className="draft-controls">
        <div className="action-row" role="group" aria-label="Crop presets">
          {CROP_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`btn btn-compact ${
                cropPreset === preset.id ? 'btn-primary' : 'btn-secondary'
              }`}
              onClick={() => handleSelectPreset(preset.id, preset.crop)}
              data-testid={`draft-crop-${preset.id}`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="action-row">
          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={handleRotate}
            data-testid="draft-rotate-button"
          >
            Rotate 90° ({rotation}°)
          </button>

          <button
            type="button"
            className={`btn btn-compact ${inkBoost ? 'btn-primary' : 'btn-secondary'}`}
            aria-pressed={inkBoost}
            onClick={() => {
              setInkBoost((prev) => !prev);
              setShowOriginalCompare(false);
            }}
            data-testid="draft-ink-boost-toggle"
          >
            {inkBoost ? 'Ink Boost: ON' : 'Ink Boost: OFF'}
          </button>

          {inkBoost && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              aria-pressed={showOriginalCompare}
              onClick={() => setShowOriginalCompare((prev) => !prev)}
              data-testid="draft-compare-original-toggle"
            >
              {showOriginalCompare ? 'Show Ink Boost' : 'Compare original'}
            </button>
          )}
        </div>
      </div>

      {renderError && (
        <div className="feedback feedback-error" role="alert" data-testid="draft-render-error">
          {renderError}
        </div>
      )}

      {!canShareWithRoom && (
        <p className="muted-text" style={{ marginTop: '0.5rem' }}>
          Waiting for a classmate&apos;s DataChannel to connect before sharing.
        </p>
      )}

      <div className="action-row" style={{ marginTop: '0.85rem' }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={processing || !renderedBytes || !canShareWithRoom}
          onClick={handleApprove}
          data-testid="draft-share-button"
        >
          Share page with room
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onDiscard}
          data-testid="draft-discard-button"
        >
          Retake / Discard
        </button>
      </div>
    </section>
  );
}
