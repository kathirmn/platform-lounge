import type { CameraCapabilities, ZoomRange } from '@platform-lounge/protocol';

export interface ExtendedMediaTrackCapabilities {
  torch?: boolean;
  zoom?: { min?: number; max?: number; step?: number };
  focusMode?: string[];
  exposureMode?: string[];
}

export interface ExtendedMediaTrackSettings {
  torch?: boolean;
  zoom?: number;
  width?: number;
  height?: number;
}

export interface CameraTrackLike {
  readonly kind: string;
  readonly readyState: MediaStreamTrackState;
  enabled: boolean;
  stop(): void;
  getCapabilities?(): ExtendedMediaTrackCapabilities;
  applyConstraints?(constraints: MediaTrackConstraints & { advanced?: Array<Record<string, unknown>> }): Promise<void>;
  getSettings?(): ExtendedMediaTrackSettings;
}

/**
 * Inspects runtime camera track capabilities safely.
 * Advertises focusMode and exposureMode ONLY if supported by the device/browser.
 */
export function readCameraCapabilities(track: CameraTrackLike): CameraCapabilities {
  let raw: ExtendedMediaTrackCapabilities = {};
  try {
    if (typeof track.getCapabilities === 'function') {
      raw = track.getCapabilities() ?? {};
    }
  } catch {
    raw = {};
  }

  const torch = Boolean(raw.torch);

  let zoom: ZoomRange | null = null;
  if (
    raw.zoom &&
    typeof raw.zoom.min === 'number' &&
    typeof raw.zoom.max === 'number' &&
    Number.isFinite(raw.zoom.min) &&
    Number.isFinite(raw.zoom.max) &&
    raw.zoom.max > raw.zoom.min
  ) {
    const step =
      typeof raw.zoom.step === 'number' && Number.isFinite(raw.zoom.step) && raw.zoom.step > 0
        ? raw.zoom.step
        : 0.1;
    zoom = {
      min: raw.zoom.min,
      max: raw.zoom.max,
      step,
    };
  }

  const focusMode =
    Array.isArray(raw.focusMode) && raw.focusMode.length > 0
      ? raw.focusMode.filter((m): m is string => typeof m === 'string')
      : undefined;

  const exposureMode =
    Array.isArray(raw.exposureMode) && raw.exposureMode.length > 0
      ? raw.exposureMode.filter((m): m is string => typeof m === 'string')
      : undefined;

  return {
    torch,
    zoom,
    ...(focusMode && focusMode.length > 0 ? { focusMode } : {}),
    ...(exposureMode && exposureMode.length > 0 ? { exposureMode } : {}),
  };
}

/**
 * Clamps a requested zoom value to [min, max] and snaps to the device step.
 */
export function clampZoom(value: number, range: ZoomRange): number {
  const clamped = Math.min(range.max, Math.max(range.min, value));
  if (range.step <= 0) {
    return Number(clamped.toFixed(4));
  }
  const steps = Math.round((clamped - range.min) / range.step);
  const snapped = Math.min(range.max, Math.max(range.min, range.min + steps * range.step));
  return Number(snapped.toFixed(4));
}

export interface ZoomCoalescer {
  schedule(value: number): void;
  cancel(): void;
}

/**
 * Coalesces rapid zoom slider updates so dragging does not flood the control DataChannel.
 */
export function createZoomCoalescer(
  sendZoom: (value: number) => void,
  intervalMs = 80
): ZoomCoalescer {
  let pendingValue: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSentAt = 0;

  const flush = () => {
    timer = null;
    if (pendingValue === null) {
      return;
    }
    const next = pendingValue;
    pendingValue = null;
    lastSentAt = Date.now();
    sendZoom(next);
  };

  return {
    schedule(value: number) {
      const now = Date.now();
      const elapsed = now - lastSentAt;
      if (elapsed >= intervalMs && timer === null) {
        lastSentAt = now;
        sendZoom(value);
        return;
      }
      pendingValue = value;
      if (timer === null) {
        timer = setTimeout(flush, Math.max(10, intervalMs - elapsed));
      }
    },
    cancel() {
      pendingValue = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
