import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureStillFromCamera,
  sanitizeAndNormalizeImage,
  type CameraTrackLike,
} from '@platform-lounge/camera';
import type { PrivateDraftInput } from './PrivateDraftReview';

interface SinglePhoneCaptureModalProps {
  readonly onCaptured: (draft: PrivateDraftInput) => void;
  readonly onCancel: () => void;
}

export function SinglePhoneCaptureModal({
  onCaptured,
  onCancel,
}: SinglePhoneCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors.
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      if (!window.isSecureContext) {
        setError('Camera capture requires an HTTPS connection.');
        return;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setError('Camera API is unavailable in this browser. Try "Choose photo" instead.');
        return;
      }
      try {
        let stream: MediaStream;
        try {
          // Independent video-only capture — never touches microphone or auto-unmutes voice.
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
        } catch (constraintErr) {
          const errName = constraintErr instanceof Error ? constraintErr.name : '';
          if (errName === 'OverconstrainedError' || errName === 'TypeError') {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw constraintErr;
          }
        }

        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        setReady(true);
      } catch (err) {
        if (cancelled) {
          return;
        }
        const name = err instanceof Error ? err.name : 'PermissionError';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setError(
            'Camera permission was denied. Allow Camera in site/phone settings, or use "Choose photo" instead.'
          );
        } else {
          setError('Could not open camera on this device. Use "Choose photo" instead.');
        }
      }
    })();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [stopCamera]);

  const handleSnap = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) {
      return;
    }
    setCapturing(true);
    setError(null);
    try {
      const captured = await captureStillFromCamera({
        track: track as unknown as CameraTrackLike,
        videoElement: videoRef.current,
      });
      // Immediately release camera hardware after snapping.
      stopCamera();
      const sanitized = await sanitizeAndNormalizeImage(captured.bytes, captured.mimeType);
      onCaptured({
        draftId: `draft_${Date.now()}`,
        source: 'single-phone-camera',
        label: 'phone-capture.jpg',
        bytes: sanitized.bytes,
        mimeType: sanitized.mimeType,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture photo.');
      setCapturing(false);
    }
  };

  return (
    <section
      className="single-phone-card"
      aria-labelledby="single-phone-heading"
      data-testid="single-phone-capture-modal"
    >
      <div className="panel-header">
        <h2 id="single-phone-heading" className="section-title">
          Use this phone camera
        </h2>
        <span className="badge badge-neutral">Video only</span>
      </div>
      <p className="panel-note">
        Frame your study page and tap Snap photo. Your camera stops immediately after capture and
        opens Private Draft Review.
      </p>

      <div className="viewfinder-box">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="viewfinder-video"
          data-testid="single-phone-video"
        />
      </div>

      {error && (
        <div className="feedback feedback-error" role="alert" data-testid="single-phone-error">
          {error}
        </div>
      )}

      <div className="action-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!ready || capturing}
          onClick={() => {
            void handleSnap();
          }}
          data-testid="single-phone-snap-button"
        >
          {capturing ? 'Capturing…' : 'Snap photo'}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            stopCamera();
            onCancel();
          }}
          data-testid="single-phone-cancel-button"
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
