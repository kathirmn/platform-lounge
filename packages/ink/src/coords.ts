export type DisplayRotation = 0 | 90 | 180 | 270;

export interface ContainRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ViewportTransform {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
  readonly rotation?: DisplayRotation;
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

/**
 * Computes the centered `object-fit: contain` rectangle of an image inside a viewport.
 */
export function computeContainRect(
  viewportWidth: number,
  viewportHeight: number,
  displayImageWidth: number,
  displayImageHeight: number
): ContainRect {
  if (
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    displayImageWidth <= 0 ||
    displayImageHeight <= 0
  ) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const scale = Math.min(viewportWidth / displayImageWidth, viewportHeight / displayImageHeight);
  const width = displayImageWidth * scale;
  const height = displayImageHeight * scale;
  const x = (viewportWidth - width) / 2;
  const y = (viewportHeight - height) / 2;

  return { x, y, width, height };
}

function getDisplayedDimensions(
  imageWidth: number,
  imageHeight: number,
  rotation: DisplayRotation
): { width: number; height: number } {
  return rotation === 90 || rotation === 270
    ? { width: imageHeight, height: imageWidth }
    : { width: imageWidth, height: imageHeight };
}

/**
 * Maps viewport-local coordinates `(vx, vy)` to normalized source-image
 * coordinates `(nx, ny)` in `[0, 1]`, reversing local pan, zoom, display
 * rotation, and `contain` letterboxing.
 *
 * Returns `null` when the pointer falls in the letterbox margin outside the image.
 */
export function viewportToNormalized(
  vx: number,
  vy: number,
  transform: ViewportTransform
): Point2D | null {
  const rotation: DisplayRotation = transform.rotation ?? 0;
  const zoom = transform.zoom > 0 ? transform.zoom : 1;

  const displayed = getDisplayedDimensions(transform.imageWidth, transform.imageHeight, rotation);
  const rect = computeContainRect(
    transform.viewportWidth,
    transform.viewportHeight,
    displayed.width,
    displayed.height
  );

  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }

  const cx = transform.viewportWidth / 2;
  const cy = transform.viewportHeight / 2;

  // Reverse pan & zoom around viewport center
  const unzoomedX = (vx - cx - transform.panX) / zoom + cx;
  const unzoomedY = (vy - cy - transform.panY) / zoom + cy;

  // Reject pointer hits inside letterbox bars outside the image rectangle
  if (
    unzoomedX < rect.x ||
    unzoomedX > rect.x + rect.width ||
    unzoomedY < rect.y ||
    unzoomedY > rect.y + rect.height
  ) {
    return null;
  }

  const dx = (unzoomedX - rect.x) / rect.width;
  const dy = (unzoomedY - rect.y) / rect.height;

  // Reverse clockwise display rotation back to source-image normalized coordinates
  let nx: number;
  let ny: number;
  switch (rotation) {
    case 90:
      nx = dy;
      ny = 1 - dx;
      break;
    case 180:
      nx = 1 - dx;
      ny = 1 - dy;
      break;
    case 270:
      nx = 1 - dy;
      ny = dx;
      break;
    case 0:
    default:
      nx = dx;
      ny = dy;
      break;
  }

  return {
    x: Math.min(1, Math.max(0, nx)),
    y: Math.min(1, Math.max(0, ny)),
  };
}

/**
 * Projects normalized source-image coordinates `(nx, ny)` in `[0, 1]` into
 * viewport-local coordinates `(vx, vy)` applying display rotation, `contain`
 * letterboxing, zoom, and pan.
 */
export function normalizedToViewport(
  nx: number,
  ny: number,
  transform: ViewportTransform
): Point2D {
  const rotation: DisplayRotation = transform.rotation ?? 0;
  const zoom = transform.zoom > 0 ? transform.zoom : 1;

  const displayed = getDisplayedDimensions(transform.imageWidth, transform.imageHeight, rotation);
  const rect = computeContainRect(
    transform.viewportWidth,
    transform.viewportHeight,
    displayed.width,
    displayed.height
  );

  // Apply clockwise display rotation to source normalized coordinates
  let dx: number;
  let dy: number;
  switch (rotation) {
    case 90:
      dx = 1 - ny;
      dy = nx;
      break;
    case 180:
      dx = 1 - nx;
      dy = 1 - ny;
      break;
    case 270:
      dx = ny;
      dy = 1 - nx;
      break;
    case 0:
    default:
      dx = nx;
      dy = ny;
      break;
  }

  const unzoomedX = rect.x + dx * rect.width;
  const unzoomedY = rect.y + dy * rect.height;

  const cx = transform.viewportWidth / 2;
  const cy = transform.viewportHeight / 2;

  return {
    x: (unzoomedX - cx) * zoom + cx + transform.panX,
    y: (unzoomedY - cy) * zoom + cy + transform.panY,
  };
}

/**
 * Projects normalized source-image coordinates `(nx, ny)` into source pixel coordinates.
 */
export function normalizedToSourcePixels(
  nx: number,
  ny: number,
  imageWidth: number,
  imageHeight: number
): Point2D {
  return {
    x: nx * imageWidth,
    y: ny * imageHeight,
  };
}
