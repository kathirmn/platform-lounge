export const STUDY_TIMER_PROTOCOL_VERSION = 1 as const;

export type StudyTimerStatus = 'idle' | 'running' | 'paused';

export interface StudyTimerPreset {
  readonly id: 'focus-25' | 'deep-50' | 'break-5';
  readonly label: string;
  readonly durationMs: number;
}

export const STUDY_TIMER_PRESETS: readonly StudyTimerPreset[] = [
  { id: 'focus-25', label: '25m Focus', durationMs: 25 * 60 * 1000 },
  { id: 'deep-50', label: '50m Deep Study', durationMs: 50 * 60 * 1000 },
  { id: 'break-5', label: '5m Break', durationMs: 5 * 60 * 1000 },
] as const;

export interface StudyTimerState {
  readonly v: typeof STUDY_TIMER_PROTOCOL_VERSION;
  readonly status: StudyTimerStatus;
  readonly phaseLabel: string;
  readonly durationMs: number;
  readonly remainingMs: number;
  readonly anchorEpochMs: number;
  readonly seq: number;
}

export interface StudyTimerMessage {
  readonly v: typeof STUDY_TIMER_PROTOCOL_VERSION;
  readonly type: 'study-timer';
  readonly state: StudyTimerState;
}

export interface RaiseHandMessage {
  readonly v: typeof STUDY_TIMER_PROTOCOL_VERSION;
  readonly type: 'raise-hand';
  readonly raised: boolean;
  readonly seq: number;
}

export type P2PStudyControlMessage = StudyTimerMessage | RaiseHandMessage;

export const MAX_TIMER_DURATION_MS = 180 * 60 * 1000;

export function createIdleTimerState(
  durationMs = STUDY_TIMER_PRESETS[0]!.durationMs,
  phaseLabel = STUDY_TIMER_PRESETS[0]!.label,
  seq = 0
): StudyTimerState {
  const safeDuration = Math.max(1000, Math.min(MAX_TIMER_DURATION_MS, Math.round(durationMs)));
  return {
    v: STUDY_TIMER_PROTOCOL_VERSION,
    status: 'idle',
    phaseLabel: phaseLabel.trim().slice(0, 32) || 'Focus',
    durationMs: safeDuration,
    remainingMs: safeDuration,
    anchorEpochMs: 0,
    seq,
  };
}

/**
 * Computes drift-free remaining milliseconds using the synchronized anchor timestamp.
 */
export function computeTimerRemainingMs(state: StudyTimerState, nowMs: number): number {
  if (state.status !== 'running') {
    return Math.max(0, Math.min(state.durationMs, state.remainingMs));
  }
  const elapsed = Math.max(0, nowMs - state.anchorEpochMs);
  return Math.max(0, state.remainingMs - elapsed);
}

export function startTimerState(prev: StudyTimerState, nowMs: number): StudyTimerState {
  const baseRemaining =
    prev.status === 'running'
      ? computeTimerRemainingMs(prev, nowMs)
      : prev.remainingMs > 0
        ? prev.remainingMs
        : prev.durationMs;
  const remaining = baseRemaining > 0 ? baseRemaining : prev.durationMs;
  return {
    ...prev,
    status: 'running',
    remainingMs: remaining,
    anchorEpochMs: Math.round(nowMs),
    seq: prev.seq + 1,
  };
}

export function pauseTimerState(prev: StudyTimerState, nowMs: number): StudyTimerState {
  if (prev.status !== 'running') {
    return prev;
  }
  return {
    ...prev,
    status: 'paused',
    remainingMs: computeTimerRemainingMs(prev, nowMs),
    anchorEpochMs: Math.round(nowMs),
    seq: prev.seq + 1,
  };
}

export function resetTimerState(
  prev: StudyTimerState,
  preset?: { durationMs: number; phaseLabel: string }
): StudyTimerState {
  const durationMs = preset
    ? Math.max(1000, Math.min(MAX_TIMER_DURATION_MS, Math.round(preset.durationMs)))
    : prev.durationMs;
  const phaseLabel = preset ? preset.phaseLabel.trim().slice(0, 32) || 'Focus' : prev.phaseLabel;
  return {
    v: STUDY_TIMER_PROTOCOL_VERSION,
    status: 'idle',
    phaseLabel,
    durationMs,
    remainingMs: durationMs,
    anchorEpochMs: 0,
    seq: prev.seq + 1,
  };
}

export function shouldAcceptTimerState(
  current: StudyTimerState,
  incoming: StudyTimerState
): boolean {
  if (incoming.v !== STUDY_TIMER_PROTOCOL_VERSION) {
    return false;
  }
  return incoming.seq > current.seq;
}

export function formatTimerDisplay(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function parseStudyControlMessage(raw: string): P2PStudyControlMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== STUDY_TIMER_PROTOCOL_VERSION || typeof obj.type !== 'string') {
    return null;
  }

  if (obj.type === 'raise-hand') {
    if (
      typeof obj.raised !== 'boolean' ||
      typeof obj.seq !== 'number' ||
      !Number.isInteger(obj.seq) ||
      obj.seq < 0
    ) {
      return null;
    }
    return {
      v: STUDY_TIMER_PROTOCOL_VERSION,
      type: 'raise-hand',
      raised: obj.raised,
      seq: obj.seq,
    };
  }

  if (obj.type === 'study-timer') {
    const s = obj.state;
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      return null;
    }
    const st = s as Record<string, unknown>;
    if (
      st.v !== STUDY_TIMER_PROTOCOL_VERSION ||
      (st.status !== 'idle' && st.status !== 'running' && st.status !== 'paused') ||
      typeof st.phaseLabel !== 'string' ||
      st.phaseLabel.trim().length === 0 ||
      st.phaseLabel.length > 32 ||
      typeof st.durationMs !== 'number' ||
      !Number.isFinite(st.durationMs) ||
      st.durationMs < 1000 ||
      st.durationMs > MAX_TIMER_DURATION_MS ||
      typeof st.remainingMs !== 'number' ||
      !Number.isFinite(st.remainingMs) ||
      st.remainingMs < 0 ||
      st.remainingMs > st.durationMs ||
      typeof st.anchorEpochMs !== 'number' ||
      !Number.isFinite(st.anchorEpochMs) ||
      st.anchorEpochMs < 0 ||
      typeof st.seq !== 'number' ||
      !Number.isInteger(st.seq) ||
      st.seq < 0
    ) {
      return null;
    }
    return {
      v: STUDY_TIMER_PROTOCOL_VERSION,
      type: 'study-timer',
      state: {
        v: STUDY_TIMER_PROTOCOL_VERSION,
        status: st.status,
        phaseLabel: st.phaseLabel.trim(),
        durationMs: Math.round(st.durationMs),
        remainingMs: Math.round(st.remainingMs),
        anchorEpochMs: Math.round(st.anchorEpochMs),
        seq: st.seq,
      },
    };
  }

  return null;
}
