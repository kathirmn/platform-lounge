import { useEffect, useRef, useState } from 'react';
import {
  STUDY_TIMER_PRESETS,
  computeTimerRemainingMs,
  formatTimerDisplay,
  type StudyTimerState,
} from '@platform-lounge/protocol';
import { playTimerChime } from '../audio/useAudioActivity';
import { Bell, BellOff } from 'lucide-react';
import { Row, RowGroup } from '../ui/kit';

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
    <section className="timer" aria-label="Synced study timer" data-testid="study-timer-panel">
      <strong className="timer-clock" data-testid="study-timer-clock">
        {formatted}
      </strong>
      <p className="timer-meta">
        <span data-testid="study-timer-phase">{timer.phaseLabel}</span>
        {' · '}
        <span data-testid="study-timer-status">
          {isFinished
            ? 'Done'
            : timer.status === 'running'
              ? 'Running'
              : timer.status === 'paused'
                ? 'Paused'
                : 'Ready'}
        </span>
      </p>

      {isHost ? (
        <>
          <div className="segments" role="group" aria-label="Timer length">
            {STUDY_TIMER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                aria-label={preset.label}
                aria-pressed={timer.phaseLabel === preset.label}
                onClick={() => onSelectPreset(preset.durationMs, preset.label)}
                data-testid={`timer-preset-${preset.id}`}
              >
                {Math.round(preset.durationMs / 60000)} min
              </button>
            ))}
          </div>
          <div className="timer-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onReset}
              data-testid="timer-reset-button"
            >
              Reset
            </button>
            {timer.status === 'running' && !isFinished ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onPause}
                data-testid="timer-pause-button"
              >
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onStart}
                data-testid="timer-start-button"
              >
                {timer.status === 'paused' ? 'Resume' : 'Start'}
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="row-note">The host controls this timer for everyone.</p>
      )}

      <RowGroup>
        <Row
          icon={chimeMuted ? BellOff : Bell}
          label="Chime when time is up"
          on={!chimeMuted}
          onClick={() => setChimeMuted((prev) => !prev)}
          data-testid="timer-chime-toggle"
        />
      </RowGroup>
    </section>
  );
}
