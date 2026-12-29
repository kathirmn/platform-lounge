import { describe, expect, it, vi } from 'vitest';
import {
  captureStillFromCamera,
  type CaptureCanvasLike,
  type ImageBitmapLike,
} from './capture.js';
import type { CameraTrackLike } from './capabilities.js';

function createLiveVideoTrack(): CameraTrackLike {
  return {
    kind: 'video',
    readyState: 'live',
    enabled: true,
    stop: vi.fn(),
    getSettings: () => ({ width: 1920, height: 1080 }),
  };
}

function createFakeCanvas(jpegPayload: Uint8Array, shouldFailBlob = false): CaptureCanvasLike {
  return {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage: vi.fn(),
    }),
    toBlob: (cb) => {
      if (shouldFailBlob) {
        cb(null);
        return;
      }
      const copy = new Uint8Array(jpegPayload.byteLength);
      copy.set(jpegPayload);
      cb(new Blob([copy.buffer], { type: 'image/jpeg' }));
    },
  };
}

describe('packages/camera capture ladder', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

  it('prefers ImageCapture.takePhoto() when available and succeeds', async () => {
    const track = createLiveVideoTrack();
    const takePhoto = vi.fn(async () => new Blob([fakeJpeg], { type: 'image/jpeg' }));
    const grabFrame = vi.fn();

    const result = await captureStillFromCamera({
      track,
      imageCaptureFactory: () => ({ takePhoto, grabFrame }),
    });

    expect(result.method).toBe('takePhoto');
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.bytes.byteLength).toBe(fakeJpeg.byteLength);
    expect(takePhoto).toHaveBeenCalledTimes(1);
    expect(grabFrame).not.toHaveBeenCalled();
  });

  it('falls back to ImageCapture.grabFrame() when takePhoto() rejects and always calls bitmap.close()', async () => {
    const track = createLiveVideoTrack();
    const closeSpy = vi.fn();
    const fakeBitmap: ImageBitmapLike = {
      width: 1280,
      height: 720,
      close: closeSpy,
    };

    const result = await captureStillFromCamera({
      track,
      imageCaptureFactory: () => ({
        takePhoto: async () => {
          throw new Error('takePhoto unsupported on this lens');
        },
        grabFrame: async () => fakeBitmap,
      }),
      canvasFactory: () => createFakeCanvas(fakeJpeg),
    });

    expect(result.method).toBe('grabFrame');
    expect(result.width).toBe(1280);
    expect(result.height).toBe(720);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('closes ImageBitmap even when canvas encoding fails and falls back to local video canvas', async () => {
    const track = createLiveVideoTrack();
    const closeSpy = vi.fn();
    const fakeBitmap: ImageBitmapLike = {
      width: 1280,
      height: 720,
      close: closeSpy,
    };

    let canvasCall = 0;
    const result = await captureStillFromCamera({
      track,
      videoElement: { videoWidth: 640, videoHeight: 480 },
      imageCaptureFactory: () => ({
        grabFrame: async () => fakeBitmap,
      }),
      canvasFactory: () => {
        canvasCall += 1;
        // First call (grabFrame) fails blob encode; second call (videoCanvas) succeeds
        return createFakeCanvas(fakeJpeg, canvasCall === 1);
      },
    });

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(result.method).toBe('videoCanvas');
    expect(result.width).toBe(640);
    expect(result.height).toBe(480);
  });
});
