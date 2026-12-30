import { useEffect, useRef, useState } from 'react';
import {
  STUDY_TIMER_PRESETS,
  computeTimerRemainingMs,
  formatTimerDisplay,
  type StudyTimerState,
} from '@platform-lounge/protocol';
import { playTimerChime } from '../audio/useAudioActivity';

export interface StudyTimerProps {
  readonly isHost: boolean;
  readonly timer: StudyTimerState;
  readonly onSelectPreset: (durationMs: number, phaseLabel: string) => void;
  readonly onStart: () => void;
  readonly onPause: () => void;
  readonly onReset: () => void;
}

export function StudyTimer({
  isHost,
  timer,
  onSelectPreset,
  onStart,
  onPause,
  onReset,
}: StudyTimerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [chimeMuted, setChimeMuted] = useState(false);
  const chimedSeqRef = useRef<number>(-1);

  useEffect(() => {
    setNowMs(Date.now());
    if (timer.status !== 'running') {
      return;
    }
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(id);
  }, [timer.status, timer.seq, timer.anchorEpochMs]);

  const remainingMs = computeTimerRemainingMs(timer, nowMs);
  const formatted = formatTimerDisplay(remainingMs);
  const isFinished = timer.status === 'running' && remainingMs === 0;

  useEffect(() => {
    if (isFinished && chimedSeqRef.current !== timer.seq) {
      chimedSeqRef.current = timer.seq;
      if (!chimeMuted) {
        playTimerChime();
      }
    }
  }, [chimeMuted, isFinished, timer.seq]);

  return (
    <section
      className="study-timer-card"
      aria-label="Synced study timer"
      data-testid="study-timer-panel"
    >
      <div className="study-timer-header">
        <div>
          <span className="eyebrow">Synced focus timer (P2P)</span>
          <div className="study-timer-readout-row">
            <strong className="study-timer-clock" data-testid="study-timer-clock">
              {formatted}
            </strong>
            <span className="badge badge-neutral" data-testid="study-timer-phase">
              {timer.phaseLabel}
            </span>
            <span
              className={`badge ${
                timer.status === 'running' && !isFinished ? 'badge-success' : 'badge-neutral'
              }`}
              data-testid="study-timer-status"
            >
              {isFinished
                ? 'Done'
                : timer.status === 'running'
                  ? 'Running'
                  : timer.status === 'paused'
                    ? 'Paused'
                    : 'Ready'}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          aria-pressed={chimeMuted}
          onClick={() => setChimeMuted((prev) => !prev)}
          data-testid="timer-chime-toggle"
        >
          {chimeMuted ? 'Chime off' : 'Chime on'}
        </button>
      </div>

      {isHost ? (
        <div className="study-timer-controls">
          <div className="action-row">
            {STUDY_TIMER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`btn btn-compact ${
                  timer.phaseLabel === preset.label ? 'btn-primary' : 'btn-secondary'
                }`}
                onClick={() => onSelectPreset(preset.durationMs, preset.label)}
                data-testid={`timer-preset-${preset.id}`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="action-row">
            {timer.status === 'running' && !isFinished ? (
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={onPause}
                data-testid="timer-pause-button"
              >
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-compact"
                onClick={onStart}
                data-testid="timer-start-button"
              >
                {timer.status === 'paused' ? 'Resume' : 'Start'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={onReset}
              data-testid="timer-reset-button"
            >
              Reset
            </button>
          </div>
        </div>
      ) : (
        <p className="muted-text" style={{ margin: '0.35rem 0 0', fontSize: '0.82rem' }}>
          Synced directly from the host over WebRTC.
        </p>
      )}
    </section>
  );
}
