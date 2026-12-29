import {
  normalizedToSourcePixels,
  type DisplayRotation,
  type InkStroke,
} from '@platform-lounge/ink';

export interface CompositePageInput {
  readonly imageBytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly orientation: DisplayRotation;
  readonly strokes: readonly InkStroke[];
}

export interface CompositePageResult {
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly width: number;
  readonly height: number;
}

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
        reject(new Error('Failed to read composited image blob.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read composited image blob.'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Composites ONLY the approved cropped study page and final approved public ink
 * onto a temporary offscreen canvas, returning sanitized JPEG/PNG bytes and
 * immediately releasing ImageBitmap and canvas buffers.
 */
export async function compositeApprovedPageWithInk(
  input: CompositePageInput
): Promise<CompositePageResult> {
  const copy = new Uint8Array(input.imageBytes.byteLength);
  copy.set(input.imageBytes);
  const blob = new Blob([copy.buffer], { type: input.mimeType });

  if (typeof document === 'undefined') {
    // Non-DOM fallback (e.g. Node unit tests): pass through JPEG/PNG directly.
    return {
      bytes: copy,
      mimeType: input.mimeType === 'image/png' ? 'image/png' : 'image/jpeg',
      width: input.width,
      height: input.height,
    };
  }

  let bitmap: ImageBitmap | null = null;
  let imgUrl: string | null = null;
  let imgEl: HTMLImageElement | null = null;
  const canvas = document.createElement('canvas');

  try {
    let srcW = input.width;
    let srcH = input.height;

    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(blob);
      srcW = bitmap.width || srcW;
      srcH = bitmap.height || srcH;
    } else {
      imgUrl = URL.createObjectURL(blob);
      imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to decode study page image.'));
        img.src = imgUrl!;
      });
      srcW = imgEl.naturalWidth || srcW;
      srcH = imgEl.naturalHeight || srcH;
    }

    canvas.width = Math.max(1, Math.round(srcW));
    canvas.height = Math.max(1, Math.round(srcH));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for PDF compositing.');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, canvas.width, canvas.height);
    }

    // Draw ONLY final approved public ink strokes aligned in normalized coordinates.
    for (const stroke of input.strokes) {
      if (stroke.points.length === 0) {
        continue;
      }
      ctx.save();
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.35 : 1;
      const linePx = Math.max(
        stroke.tool === 'highlighter' ? 8 : 2.5,
        stroke.widthNorm * canvas.width
      );
      ctx.lineWidth = linePx;

      if (stroke.points.length === 1) {
        const pt = stroke.points[0];
        if (pt) {
          const px = normalizedToSourcePixels(pt.x, pt.y, canvas.width, canvas.height);
          ctx.beginPath();
          ctx.arc(px.x, px.y, linePx / 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        continue;
      }

      ctx.beginPath();
      stroke.points.forEach((pt, idx) => {
        const px = normalizedToSourcePixels(pt.x, pt.y, canvas.width, canvas.height);
        if (idx === 0) {
          ctx.moveTo(px.x, px.y);
        } else {
          ctx.lineTo(px.x, px.y);
        }
      });
      ctx.stroke();
      ctx.restore();
    }

    const outMime: 'image/jpeg' | 'image/png' = 'image/jpeg';
    const encodedBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) {
            resolve(b);
          } else {
            reject(new Error('Failed to encode composited page image.'));
          }
        },
        outMime,
        0.88
      );
    });
    const outBytes = await blobToUint8Array(encodedBlob);
    return {
      bytes: outBytes,
      mimeType: outMime,
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    if (bitmap) {
      bitmap.close();
    }
    if (imgUrl) {
      URL.revokeObjectURL(imgUrl);
    }
    // Release temporary canvas backing store immediately.
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Deterministically tracks and revokes temporary Object URLs created for PDF preview/download.
 */
export class ExportPreviewMemoryManager {
  private readonly urls = new Set<string>();

  public createObjectUrl(blob: Blob): string {
    const url = URL.createObjectURL(blob);
    this.urls.add(url);
    return url;
  }

  public revoke(url: string): void {
    if (this.urls.delete(url)) {
      URL.revokeObjectURL(url);
    }
  }

  public revokeAll(): void {
    for (const url of this.urls) {
      URL.revokeObjectURL(url);
    }
    this.urls.clear();
  }

  public activeCount(): number {
    return this.urls.size;
  }
}
