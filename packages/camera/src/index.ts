export {
  clampZoom,
  createZoomCoalescer,
  readCameraCapabilities,
  type CameraTrackLike,
  type ExtendedMediaTrackCapabilities,
  type ExtendedMediaTrackSettings,
  type ZoomCoalescer,
} from './capabilities.js';

export {
  PhoneCameraController,
  type PhoneCameraControllerOptions,
} from './controller.js';

export {
  captureStillFromCamera,
  type CaptureCanvasContextLike,
  type CaptureCanvasLike,
  type CaptureMethod,
  type CaptureStillOptions,
  type CapturedStill,
  type ImageBitmapLike,
  type ImageCaptureLike,
  type VideoSourceLike,
} from './capture.js';

export {
  DraftMemoryManager,
  FULL_CROP,
  HARD_DERIVATIVE_MAX_BYTES,
  MAX_DECODED_DIMENSION,
  MAX_DECODED_PIXELS,
  MAX_IMPORT_RAW_BYTES,
  MAX_OUTPUT_LONG_EDGE,
  TARGET_DERIVATIVE_BYTES,
  applyInkBoostPixels,
  clampCropRect,
  detectImageSignature,
  hasExifApp1Marker,
  renderApprovedDerivative,
  sanitizeAndNormalizeImage,
  validateDecodedDimensions,
  validateRawImageInput,
  type CropRect,
  type DerivativeOptions,
  type ImageValidationResult,
  type NormalizedImageResult,
  type SupportedPipelineMime,
} from './imagePipeline.js';
