import { describe, expect, it, vi } from 'vitest';
import {
  DraftMemoryManager,
  MAX_DECODED_DIMENSION,
  MAX_IMPORT_RAW_BYTES,
  applyInkBoostPixels,
  clampCropRect,
  detectImageSignature,
  hasExifApp1Marker,
  validateDecodedDimensions,
  validateRawImageInput,
} from './imagePipeline.js';

describe('packages/camera imagePipeline', () => {
  // Minimal synthetic JPEG with an injected APP1 (0xFF 0xE1) EXIF/GPS segment
  const jpegWithExif = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe1, 0x00, 0x0c, // APP1 marker + length 12
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x47, 0x50, 0x53, 0x00, // fake GPS payload
    0xff, 0xda, 0x00, 0x02, // SOS
    0xff, 0xd9, // EOI
  ]);

  const jpegWithoutExif = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, // APP0 JFIF only
    0xff, 0xda, 0x00, 0x02, // SOS
    0xff, 0xd9, // EOI
  ]);

  it('detects APP1 EXIF/GPS markers in JPEGs and confirms clean re-encoded JPEGs lack APP1', () => {
    expect(hasExifApp1Marker(jpegWithExif)).toBe(true);
    expect(hasExifApp1Marker(jpegWithoutExif)).toBe(false);
    expect(detectImageSignature(jpegWithExif)).toBe('image/jpeg');
  });

  it('rejects empty, oversized (>20 MB), unsupported MIME, and malformed raw image inputs', () => {
    expect(validateRawImageInput(new Uint8Array(0), 'image/png').ok).toBe(false);
    expect(
      validateRawImageInput(new Uint8Array(MAX_IMPORT_RAW_BYTES + 1), 'image/jpeg').ok
    ).toBe(false);
    expect(validateRawImageInput(jpegWithoutExif, 'application/pdf').ok).toBe(false);

    // Random garbage bytes with image/png MIME must be rejected
    const garbage = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c]);
    const res = validateRawImageInput(garbage, 'image/png');
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('malformed_image');
    }

    expect(validateRawImageInput(jpegWithoutExif, 'image/jpeg')).toEqual({
      ok: true,
      mimeType: 'image/jpeg',
    });
  });

  it('rejects excessive decoded dimensions and pixel counts before allocating buffers', () => {
    expect(validateDecodedDimensions(1920, 1080).ok).toBe(true);
    expect(validateDecodedDimensions(0, 1080).ok).toBe(false);
    expect(validateDecodedDimensions(MAX_DECODED_DIMENSION + 1, 1000)).toEqual({
      ok: false,
      reason: 'dimensions_too_large',
    });
    expect(validateDecodedDimensions(6000, 6000)).toEqual({
      ok: false,
      reason: 'pixel_count_too_large',
    });
  });

  it('applies Ink Boost contrast enhancement for faint pencil strokes without mutating original copy', () => {
    // 10 pixels: 8 off-white paper pixels (215, 210, 200) and 2 faint pencil strokes (145, 145, 150)
    const original = new Uint8ClampedArray(10 * 4);
    for (let i = 0; i < 8; i += 1) {
      original[i * 4] = 215;
      original[i * 4 + 1] = 210;
      original[i * 4 + 2] = 200;
      original[i * 4 + 3] = 255;
    }
    for (let i = 8; i < 10; i += 1) {
      original[i * 4] = 145;
      original[i * 4 + 1] = 145;
      original[i * 4 + 2] = 150;
      original[i * 4 + 3] = 255;
    }

    const boosted = new Uint8ClampedArray(original);
    applyInkBoostPixels(boosted);

    // Grayscale output (R === G === B)
    expect(boosted[0]).toBe(boosted[1]);
    expect(boosted[1]).toBe(boosted[2]);
    // Paper lifted near white, faint pencil darkened significantly for higher contrast
    expect(boosted[0] ?? 0).toBeGreaterThan(240);
    expect(boosted[8 * 4] ?? 255).toBeLessThan(80);
    // Original buffer remains untouched
    expect(original[0]).toBe(215);
    expect(original[8 * 4]).toBe(145);
  });

  it('clamps crop rectangles and revokes all Object URLs via DraftMemoryManager', () => {
    expect(clampCropRect({ x: -0.5, y: 0.99, width: 2, height: 0.001 })).toEqual({
      x: 0,
      y: 0.95,
      width: 1,
      height: 0.05,
    });

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createMock = vi.fn(() => 'blob:mock-1');
    const revokeMock = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createMock });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeMock });

    try {
      const mgr = new DraftMemoryManager();
      const url = mgr.createObjectUrl(jpegWithoutExif, 'image/jpeg');
      expect(url).toBe('blob:mock-1');
      expect(mgr.activeCount).toBe(1);

      mgr.revokeAll();
      expect(mgr.activeCount).toBe(0);
      expect(revokeMock).toHaveBeenCalledWith('blob:mock-1');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: origRevoke });
    }
  });
});
