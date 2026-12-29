export {
  computeContainRect,
  normalizedToSourcePixels,
  normalizedToViewport,
  viewportToNormalized,
  type ContainRect,
  type DisplayRotation,
  type Point2D,
  type ViewportTransform,
} from './coords.js';

export {
  INK_CHANNEL_LABEL,
  INK_PROTOCOL_VERSION,
  MAX_STROKE_POINTS,
  POINTER_CHANNEL_LABEL,
  parseCompanionSketchMessage,
  parseInkMessage,
  validateAndStampCompanionStroke,
  type CompanionInkSyncMessage,
  type CompanionPointerMessage,
  type CompanionSketchMessage,
  type CompanionStrokeCommitMessage,
  type CompanionStrokeDraft,
  type CompanionStrokeUndoMessage,
  type DrawableInkTool,
  type InkChannelMessage,
  type InkStroke,
  type InkTool,
  type PageActiveMessage,
  type PointerClearMessage,
  type PointerMoveMessage,
  type SharedPageMeta,
  type StrokeCommitMessage,
  type StrokeUndoMessage,
} from './protocol.js';

export { InkPageStore, type RemotePointerState } from './store.js';
