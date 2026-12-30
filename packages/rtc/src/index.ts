export {
  DEFAULT_STUN_SERVERS,
  OPUS_TARGET_BITRATE_BPS,
  PAGE_TRANSFER_CHANNEL_LABEL,
  StudyPeerConnection,
  configureAudioSenderParameters,
  preferMonoOpusSdp,
  selectNegotiationRole,
  type NegotiationRole,
  type PeerConnectionState,
  type StudyPeerConnectionCallbacks,
  type StudyPeerConnectionOptions,
} from './peerConnection.js';

export {
  CompanionPeerConnection,
  type CompanionDiagnostics,
  type CompanionLinkSide,
  type CompanionPeerConnectionCallbacks,
  type CompanionPeerConnectionOptions,
} from './companionConnection.js';

export {
  DIRECT_GRACE_MS,
  RENEW_AT_TTL_FRACTION,
  type RelayCredentials,
  type RelayNotice,
} from './turnRecovery.js';
export { studentNeighbors, DeliveryLedger } from './mesh/index.js';
export { allLocal, classifyRoute, type Route } from './routeClassifier.js';
export {
  LIVE_DESK_LEVELS,
  LiveDeskBroadcaster,
  LiveDeskLadder,
  liveDeskConstraints,
  type LiveDeskLink,
  type LiveDeskQuality,
  type LiveDeskStatus,
} from './liveDesk.js';
export { previewConstraints, type LinkSample } from './lanTurbo.js';

export { FaceLadder, watchScreen, type FaceQualityProfile } from './hangout.js';
export {
  AUTO_DUCK_FACTOR,
  ClockOffsetEstimator,
  DRIFT_HOLD_THRESHOLD_SEC,
  DRIFT_NUDGE_FAST_RATE,
  DRIFT_NUDGE_SLOW_RATE,
  DRIFT_RELEASE_THRESHOLD_SEC,
  DRIFT_SEEK_THRESHOLD_SEC,
  canControlWatch,
  computeDuckedVolume,
  computeTargetMediaSec,
  evaluateDriftCorrection,
  shouldAcceptWatchSync,
  type ClockSample,
  type DriftAction,
} from './watchSync.js';
