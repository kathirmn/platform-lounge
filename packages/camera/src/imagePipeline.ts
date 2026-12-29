import type { CameraRotationDegrees } from '@platform-lounge/protocol';

export const MAX_IMPORT_RAW_BYTES = 20 * 1024 * 1024;
export const MAX_DECODED_DIMENSION = 8192;
export const MAX_DECODED_PIXELS = 25_000_000;
export const TARGET_DERIVATIVE_BYTES = 512 * 1024;
export const HARD_DERIVATIVE_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_OUTPUT_LONG_EDGE = 2048;

export type SupportedPipelineMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface CropRect {
  /** Normalized 0..1 */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 };

export interface NormalizedImageResult {
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly width: number;
  readonly height: number;
}

export interface DerivativeOptions {
  readonly crop?: CropRect;
  readonly rotation?: CameraRotationDegrees;
  readonly inkBoost?: boolean;
  readonly targetBytes?: number;
  readonly maxBytes?: number;
  readonly maxLongEdge?: number;
}

export type ImageValidationResult =
  | { readonly ok: true; readonly mimeType: SupportedPipelineMime }
  | { readonly ok: false; readonly reason: string; readonly message: string };

const ALLOWED_MIMES = new Set<string>(['image/jpeg', 'image/png', 'image/webp']);

/**
 * Checks raw image magic bytes before decoding to reject malformed or disguised files.
 */
export function detectImageSignature(bytes: Uint8Array): SupportedPipelineMime | null {
  if (bytes.byteLength < 12) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Validates raw file MIME, byte size, and magic header BEFORE allocating any decode buffers.
 */
export function validateRawImageInput(
  bytes: Uint8Array,
  declaredMime?: string
): ImageValidationResult {
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, reason: 'empty_file', message: 'Selected image file is empty.' };
  }
  if (bytes.byteLength > MAX_IMPORT_RAW_BYTES) {
    return {
      ok: false,
      reason: 'raw_file_too_large',
      message: 'Image exceeds the 20 MB import limit. Choose a smaller photo or screenshot.',
    };
  }
  if (declaredMime && !ALLOWED_MIMES.has(declaredMime)) {
    return {
      ok: false,
      reason: 'unsupported_mime_type',
      message: 'Only PNG, JPEG, and WebP images are supported.',
    };
  }
  const detected = detectImageSignature(bytes);
  if (!detected) {
    return {
      ok: false,
      reason: 'malformed_image',
      message: 'File does not contain a valid PNG, JPEG, or WebP header.',
    };
  }
  return { ok: true, mimeType: detected };
}

/**
 * Validates decoded pixel dimensions before allocating large canvas buffers.
 */
export function validateDecodedDimensions(width: number, height: number): {
  readonly ok: boolean;
  readonly reason?: string;
} {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ok: false, reason: 'invalid_dimensions' };
  }
  if (width > MAX_DECODED_DIMENSION || height > MAX_DECODED_DIMENSION) {
    return { ok: false, reason: 'dimensions_too_large' };
  }
  if (width * height > MAX_DECODED_PIXELS) {
    return { ok: false, reason: 'pixel_count_too_large' };
  }
  return { ok: true };
}

/**
 * Clamps a normalized crop rectangle safely into [0..1] with a minimum 5% size.
 */
export function clampCropRect(crop?: CropRect): CropRect {
  if (!crop) {
    return FULL_CROP;
  }
  const minSize = 0.05;
  const x = Math.min(1 - minSize, Math.max(0, Number.isFinite(crop.x) ? crop.x : 0));
  const y = Math.min(1 - minSize, Math.max(0, Number.isFinite(crop.y) ? crop.y : 0));
  const width = Math.min(1 - x, Math.max(minSize, Number.isFinite(crop.width) ? crop.width : 1));
  const height = Math.min(
    1 - y,
    Math.max(minSize, Number.isFinite(crop.height) ? crop.height : 1)
  );
  return { x, y, width, height };
}

/**
 * Checks whether a JPEG byte array contains an APP1 (0xFF 0xE1) EXIF/GPS metadata segment.
 */
export function hasExifApp1Marker(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return false;
  }
  let offset = 2;
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      break;
    }
    const marker = bytes[offset + 1] ?? 0;
    // Start of Scan (0xDA) or End of Image (0xD9) ends metadata headers.
    if (marker === 0xda || marker === 0xd9) {
      break;
    }
    if (marker === 0xe1) {
      return true;
    }
    const segLen = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (segLen < 2) {
      break;
    }
    offset += 2 + segLen;
  }
  return false;
}

/**
 * Applies Ink Boost in-place on RGBA pixel data:
 * converts to grayscale luminance, stretches contrast around the paper white point
 * (90th percentile) and ink dark point (5th percentile), and applies a gentle S-curve
 * so faint pencil handwriting becomes crisp against a clean light background.
 */
export function applyInkBoostPixels(data: Uint8ClampedArray): void {
  const pixelCount = Math.floor(data.length / 4);
  if (pixelCount === 0) {
    return;
  }

  const histogram = new Uint32Array(256);
  const lumas = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const r = data[idx] ?? 0;
    const g = data[idx + 1] ?? 0;
    const b = data[idx + 2] ?? 0;
    const luma = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    lumas[i] = luma;
    histogram[luma] = (histogram[luma] ?? 0) + 1;
  }

  // Find 3rd percentile (darkest ink) and 88th percentile (paper background)
  const lowTarget = Math.max(1, Math.floor(pixelCount * 0.03));
  const highTarget = Math.max(1, Math.floor(pixelCount * 0.88));
  let low = 0;
  let high = 255;
  let acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += histogram[v] ?? 0;
    if (acc >= lowTarget) {
      low = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += histogram[v] ?? 0;
    if (acc >= highTarget) {
      high = v;
      break;
    }
  }

  const span = Math.max(24, high - low);

  for (let i = 0; i < pixelCount; i += 1) {
    const raw = lumas[i] ?? 0;
    // Normalize into [0..1] against adaptive paper/ink bounds
    let norm = (raw - low) / span;
    if (norm < 0) norm = 0;
    if (norm > 1) norm = 1;

    // Gentle gamma/contrast boost: darken faint pencil strokes, lift paper near white
    const boosted = norm < 0.72 ? Math.pow(norm / 0.72, 1.45) * 0.72 : 0.72 + ((norm - 0.72) / 0.28) * 0.28;
    const out = Math.min(255, Math.max(0, Math.round(boosted * 255)));

    const idx = i * 4;
    data[idx] = out;
    data[idx + 1] = out;
    data[idx + 2] = out;
  }
}

interface DecodedImageHandle {
  readonly source: CanvasImageSource;
  readonly width: number;
  readonly height: number;
  close(): void;
}

async function decodeWithOrientation(
  bytes: Uint8Array,
  mimeType: SupportedPipelineMime
): Promise<DecodedImageHandle> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => {
        try {
          bitmap.close();
        } catch {
          // Ignore close errors.
        }
      },
    };
  }

  if (typeof Image !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return {
        source: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        close: () => {
          URL.revokeObjectURL(url);
        },
      };
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }

  throw new Error('No image decoder available in this environment.');
}

async function encodeCanvas(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), 'image/jpeg', quality);
  });
  if (!blob || blob.size === 0) {
    throw new Error('Failed to encode image derivative.');
  }
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Decodes an image with orientation normalization, validates dimensions,
 * strips ALL EXIF/GPS metadata by re-encoding through `<canvas>`, applies
 * optional crop, rotation, and Ink Boost, and compresses toward ~0.5 MB
 * (strictly bounded under the 2 MiB hard ceiling).
 */
export async function renderApprovedDerivative(
  sourceBytes: Uint8Array,
  declaredMime?: string,
  options: DerivativeOptions = {}
): Promise<NormalizedImageResult> {
  const validation = validateRawImageInput(sourceBytes, declaredMime);
  if (!validation.ok) {
    throw new Error(validation.message);
  }

  const targetBytes = options.targetBytes ?? TARGET_DERIVATIVE_BYTES;
  const maxBytes = options.maxBytes ?? HARD_DERIVATIVE_MAX_BYTES;
  const initialMaxEdge = options.maxLongEdge ?? MAX_OUTPUT_LONG_EDGE;
  const crop = clampCropRect(options.crop);
  const rotation = options.rotation ?? 0;
  const inkBoost = Boolean(options.inkBoost);

  const decoded = await decodeWithOrientation(sourceBytes, validation.mimeType);
  try {
    const dimCheck = validateDecodedDimensions(decoded.width, decoded.height);
    if (!dimCheck.ok) {
      throw new Error(`Image dimensions rejected (${dimCheck.reason}).`);
    }

    const sx = Math.floor(crop.x * decoded.width);
    const sy = Math.floor(crop.y * decoded.height);
    const sw = Math.max(1, Math.floor(crop.width * decoded.width));
    const sh = Math.max(1, Math.floor(crop.height * decoded.height));

    const rotated = rotation === 90 || rotation === 270;
    const baseOutW = rotated ? sh : sw;
    const baseOutH = rotated ? sw : sh;

    const edgeSteps = [initialMaxEdge, 1600, 1280, 960];
    const qualitySteps = [0.86, 0.76, 0.66, 0.56];

    let bestBytes: Uint8Array | null = null;
    let bestWidth = baseOutW;
    let bestHeight = baseOutH;

    for (const maxEdge of edgeSteps) {
      const longEdge = Math.max(baseOutW, baseOutH);
      const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
      const outW = Math.max(1, Math.round(baseOutW * scale));
      const outH = Math.max(1, Math.round(baseOutH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('2D canvas context unavailable.');
      }

      ctx.save();
      ctx.translate(outW / 2, outH / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      const drawW = rotated ? outH : outW;
      const drawH = rotated ? outW : outH;
      ctx.drawImage(decoded.source, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
      ctx.restore();

      if (inkBoost) {
        const imageData = ctx.getImageData(0, 0, outW, outH);
        applyInkBoostPixels(imageData.data);
        ctx.putImageData(imageData, 0, 0);
      }

      for (const quality of qualitySteps) {
        const encoded = await encodeCanvas(canvas, quality);
        bestBytes = encoded;
        bestWidth = outW;
        bestHeight = outH;
        if (encoded.byteLength <= targetBytes) {
          return {
            bytes: encoded,
            mimeType: 'image/jpeg',
            width: outW,
            height: outH,
          };
        }
      }

      if (bestBytes && bestBytes.byteLength <= maxBytes && maxEdge <= 1280) {
        return {
          bytes: bestBytes,
          mimeType: 'image/jpeg',
          width: bestWidth,
          height: bestHeight,
        };
      }
    }

    if (!bestBytes || bestBytes.byteLength > maxBytes) {
      throw new Error('Unable to compress image under the 2 MiB pilot ceiling.');
    }

    return {
      bytes: bestBytes,
      mimeType: 'image/jpeg',
      width: bestWidth,
      height: bestHeight,
    };
  } finally {
    decoded.close();
  }
}

/**
 * Sanitizes a newly captured or imported image (validates, normalizes orientation,
 * strips EXIF/GPS metadata, and guarantees it fits within the 2 MiB transfer cap).
 */
export async function sanitizeAndNormalizeImage(
  sourceBytes: Uint8Array,
  declaredMime?: string
): Promise<NormalizedImageResult> {
  return renderApprovedDerivative(sourceBytes, declaredMime, {
    crop: FULL_CROP,
    rotation: 0,
    inkBoost: false,
    targetBytes: 900 * 1024,
    maxBytes: HARD_DERIVATIVE_MAX_BYTES,
    maxLongEdge: MAX_OUTPUT_LONG_EDGE,
  });
}

/**
 * Deterministic Object URL and draft buffer lifecycle tracker.
 * Ensures unpublished originals and preview URLs are revoked on approve, discard, or revoke.
 */
export class DraftMemoryManager {
  private readonly urls = new Set<string>();

  public createObjectUrl(bytes: Uint8Array, mimeType: string): string {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: mimeType }));
    this.urls.add(url);
    return url;
  }

  public revoke(url: string): void {
    if (!this.urls.has(url)) {
      return;
    }
    this.urls.delete(url);
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors.
    }
  }

  public revokeAll(): void {
    for (const url of this.urls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors.
      }
    }
    this.urls.clear();
  }

  public get activeCount(): number {
    return this.urls.size;
  }
}
