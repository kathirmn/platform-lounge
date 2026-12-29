import type { CameraTrackLike } from './capabilities.js';

export type CaptureMethod = 'takePhoto' | 'grabFrame' | 'videoCanvas';

export interface CapturedStill {
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly method: CaptureMethod;
}

export interface ImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface ImageCaptureLike {
  takePhoto?(): Promise<Blob>;
  grabFrame?(): Promise<ImageBitmapLike>;
}

export interface VideoSourceLike {
  readonly videoWidth: number;
  readonly videoHeight: number;
}

export interface CaptureCanvasContextLike {
  drawImage(image: unknown, dx: number, dy: number, dWidth?: number, dHeight?: number): void;
}

export interface CaptureCanvasLike {
  width: number;
  height: number;
  getContext(type: '2d'): CaptureCanvasContextLike | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
}

export interface CaptureStillOptions {
  readonly track: CameraTrackLike;
  readonly videoElement?: VideoSourceLike | null;
  readonly quality?: number;
  readonly imageCaptureFactory?: (track: CameraTrackLike) => ImageCaptureLike | null;
  readonly canvasFactory?: (width: number, height: number) => CaptureCanvasLike;
}

function defaultImageCaptureFactory(track: CameraTrackLike): ImageCaptureLike | null {
  const GlobalImageCapture = (
    globalThis as unknown as {
      ImageCapture?: new (track: unknown) => ImageCaptureLike;
    }
  ).ImageCapture;

  if (typeof GlobalImageCapture !== 'function') {
    return null;
  }
  try {
    return new GlobalImageCapture(track);
  } catch {
    return null;
  }
}

function defaultCanvasFactory(width: number, height: number): CaptureCanvasLike {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas as unknown as CaptureCanvasLike;
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Failed to read captured blob.'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsArrayBuffer(blob);
  });
}

async function encodeCanvasToJpeg(
  canvas: CaptureCanvasLike,
  quality: number
): Promise<{ bytes: Uint8Array; mimeType: 'image/jpeg' | 'image/png' }> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), 'image/jpeg', quality);
  });
  if (!blob || blob.size === 0) {
    throw new Error('Canvas failed to encode captured frame.');
  }
  const bytes = await blobToBytes(blob);
  const mimeType = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
  return { bytes, mimeType };
}

function normalizeCaptureMime(type: string): 'image/jpeg' | 'image/png' | 'image/webp' {
  if (type === 'image/png') return 'image/png';
  if (type === 'image/webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Phone-side still capture ladder (Phase 3C):
 * 1. `ImageCapture.takePhoto()` (highest native sensor resolution before WebRTC compression)
 * 2. `ImageCapture.grabFrame()` (always calling `bitmap.close()` in `finally` to avoid mobile OOM)
 * 3. Local `<video>` drawn onto an offscreen `<canvas>` at `videoWidth × videoHeight`
 */
export async function captureStillFromCamera(
  options: CaptureStillOptions
): Promise<CapturedStill> {
  const { track, videoElement } = options;
  const quality = options.quality ?? 0.92;
  const makeImageCapture = options.imageCaptureFactory ?? defaultImageCaptureFactory;
  const makeCanvas = options.canvasFactory ?? defaultCanvasFactory;

  if (track.kind !== 'video' || track.readyState !== 'live' || !track.enabled) {
    throw new Error('Camera video track is not live.');
  }

  const settings = track.getSettings?.() ?? {};
  const fallbackWidth = typeof settings.width === 'number' && settings.width > 0 ? settings.width : 0;
  const fallbackHeight =
    typeof settings.height === 'number' && settings.height > 0 ? settings.height : 0;

  const imageCapture = makeImageCapture(track);

  // 1. Try ImageCapture.takePhoto()
  if (imageCapture && typeof imageCapture.takePhoto === 'function') {
    try {
      const photoBlob = await imageCapture.takePhoto();
      if (photoBlob && photoBlob.size > 0) {
        const bytes = await blobToBytes(photoBlob);
        return {
          bytes,
          mimeType: normalizeCaptureMime(photoBlob.type),
          width: fallbackWidth,
          height: fallbackHeight,
          method: 'takePhoto',
        };
      }
    } catch {
      // Fall through cleanly to grabFrame().
    }
  }

  // 2. Fallback to ImageCapture.grabFrame() — always close ImageBitmap immediately.
  if (imageCapture && typeof imageCapture.grabFrame === 'function') {
    let bitmap: ImageBitmapLike | null = null;
    try {
      bitmap = await imageCapture.grabFrame();
      if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
        const canvas = makeCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('2D canvas context unavailable.');
        }
        ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height);
        const encoded = await encodeCanvasToJpeg(canvas, quality);
        return {
          bytes: encoded.bytes,
          mimeType: encoded.mimeType,
          width: bitmap.width,
          height: bitmap.height,
          method: 'grabFrame',
        };
      }
    } catch {
      // Fall through cleanly to local <video> canvas capture.
    } finally {
      if (bitmap) {
        try {
          bitmap.close();
        } catch {
          // Ignore bitmap close errors.
        }
      }
    }
  }

  // 3. Fallback to drawing local <video> at native videoWidth × videoHeight.
  if (videoElement && videoElement.videoWidth > 0 && videoElement.videoHeight > 0) {
    const canvas = makeCanvas(videoElement.videoWidth, videoElement.videoHeight);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable for video capture.');
    }
    ctx.drawImage(videoElement, 0, 0, videoElement.videoWidth, videoElement.videoHeight);
    const encoded = await encodeCanvasToJpeg(canvas, quality);
    return {
      bytes: encoded.bytes,
      mimeType: encoded.mimeType,
      width: videoElement.videoWidth,
      height: videoElement.videoHeight,
      method: 'videoCanvas',
    };
  }

  throw new Error('All camera capture methods failed (takePhoto, grabFrame, and video canvas).');
}
