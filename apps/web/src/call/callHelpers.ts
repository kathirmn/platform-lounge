export type PipCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type CallVideoFilterId = 'none' | 'warm-studio' | 'low-light';

export interface CallVideoFilterPreset {
  readonly id: CallVideoFilterId;
  readonly label: string;
  readonly cssFilter: string;
}

export const CALL_VIDEO_FILTERS: readonly CallVideoFilterPreset[] = [
  { id: 'none', label: 'None', cssFilter: 'none' },
  {
    id: 'warm-studio',
    label: 'Warm Studio',
    cssFilter: 'contrast(1.06) saturate(1.12) sepia(0.12) brightness(1.04)',
  },
  {
    id: 'low-light',
    label: 'Low-Light Boost',
    cssFilter: 'brightness(1.24) contrast(1.08) saturate(1.05)',
  },
] as const;

export function getCallVideoFilterCss(id: CallVideoFilterId): string {
  return CALL_VIDEO_FILTERS.find((f) => f.id === id)?.cssFilter ?? 'none';
}

/**
 * Snaps a floating self-view PiP card center coordinate to the nearest of the 4 viewport corners.
 */
export function snapPipToCorner(params: {
  readonly centerX: number;
  readonly centerY: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
}): PipCorner {
  const isRight = params.centerX >= params.stageWidth / 2;
  const isBottom = params.centerY >= params.stageHeight / 2;
  if (!isBottom && !isRight) return 'top-left';
  if (!isBottom && isRight) return 'top-right';
  if (isBottom && !isRight) return 'bottom-left';
  return 'bottom-right';
}

/**
 * Formats live call elapsed duration in MM:SS (or HH:MM:SS after 1 hour).
 */
export function formatCallDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export const AUTO_HIDE_CONTROLS_MS = 4000;

/**
 * Determines whether the Call Mode glass controls should auto-hide after inactivity.
 * Always keeps controls visible when audio-only, paused, or focus is inside controls for accessibility.
 */
export function shouldAutoHideCallControls(params: {
  readonly hasActiveVideo: boolean;
  readonly audioOnly: boolean;
  readonly focusInsideControls: boolean;
  readonly idleMs: number;
}): boolean {
  if (!params.hasActiveVideo || params.audioOnly || params.focusInsideControls) {
    return false;
  }
  return params.idleMs >= AUTO_HIDE_CONTROLS_MS;
}
