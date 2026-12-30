import { useEffect, useRef, useState } from 'react';
import type { ScreenContentHint } from '../room/useStudyScreenShare';

export interface StudyScreenStageProps {
  readonly presenterName: string;
  readonly isLocalPresenter: boolean;
  readonly stream: MediaStream | null;
  readonly tabAudioStream: MediaStream | null;
  readonly contentHint: ScreenContentHint;
  readonly onContentHintChange: (hint: ScreenContentHint) => void;
  readonly onStopSharing: () => void;
  readonly hasDeckPages: boolean;
  readonly activeTab: 'screen' | 'deck';
  readonly onTabChange: (tab: 'screen' | 'deck') => void;
}

export function StudyScreenStage({
  presenterName,
  isLocalPresenter,
  stream,
  tabAudioStream,
  contentHint,
  onContentHintChange,
  onStopSharing,
  hasDeckPages,
  activeTab,
  onTabChange,
}: StudyScreenStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [playBlocked, setPlayBlocked] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);

  const canPip =
    typeof document !== 'undefined' &&
    Boolean(document.pictureInPictureEnabled) &&
    Boolean(stream);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream) {
      void el
        .play()
        .then(() => setPlayBlocked(false))
        .catch(() => setPlayBlocked(true));
    }
    return () => {
      el.srcObject = null;
    };
  }, [stream, activeTab]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = tabAudioStream;
    if (tabAudioStream) {
      void el
        .play()
        .then(() => setAudioBlocked(false))
        .catch(() => setAudioBlocked(true));
    }
    return () => {
      el.srcObject = null;
    };
  }, [tabAudioStream]);

  const handleFullscreen = () => {
    const el = containerRef.current;
    if (!el || typeof el.requestFullscreen !== 'function') return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.().catch(() => undefined);
    } else {
      void el.requestFullscreen().catch(() => undefined);
    }
  };

  const handlePip = () => {
    const video = videoRef.current;
    if (!video || !canPip) return;
    if (document.pictureInPictureElement === video) {
      void document.exitPictureInPicture?.().catch(() => undefined);
    } else if (typeof video.requestPictureInPicture === 'function') {
      void video.requestPictureInPicture().catch(() => undefined);
    }
  };

  return (
    <section
      ref={containerRef}
      className={`card study-screen-stage${expanded ? ' study-screen-stage-expanded' : ''}`}
      data-testid="study-screen-stage"
    >
      <div className="study-screen-header">
        <div className="badge-row">
          <span className="badge badge-info">SHARED SCREEN</span>
          <strong>{isLocalPresenter ? 'You are sharing your screen' : `${presenterName} is sharing`}</strong>
        </div>

        <div className="action-row" style={{ margin: 0 }}>
          {hasDeckPages && (
            <div className="btn-group" role="tablist" aria-label="Study stage view">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'screen'}
                className={`btn btn-compact ${activeTab === 'screen' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTabChange('screen')}
                data-testid="study-stage-tab-screen"
              >
                Shared Screen
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'deck'}
                className={`btn btn-compact ${activeTab === 'deck' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => onTabChange('deck')}
                data-testid="study-stage-tab-deck"
              >
                Study Deck
              </button>
            </div>
          )}

          {isLocalPresenter && (
            <select
              aria-label="Study screen quality"
              className="theme-select"
              value={contentHint}
              onChange={(e) => onContentHintChange(e.target.value as ScreenContentHint)}
              data-testid="study-screen-hint-select"
            >
              <option value="detail">Sharp text / code</option>
              <option value="motion">Smooth video</option>
            </select>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={() => setExpanded((v) => !v)}
            data-testid="study-screen-pin-button"
          >
            {expanded ? 'Standard size' : 'Pin / Expand'}
          </button>

          <button
            type="button"
            className="btn btn-secondary btn-compact"
            onClick={handleFullscreen}
            disabled={typeof HTMLElement === 'undefined' || !containerRef.current?.requestFullscreen}
            data-testid="study-screen-fullscreen-button"
          >
            Fullscreen
          </button>

          {canPip && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={handlePip}
              data-testid="study-screen-pip-button"
            >
              PiP
            </button>
          )}

          {isLocalPresenter && (
            <button
              type="button"
              className="btn btn-danger btn-compact"
              onClick={onStopSharing}
              data-testid="study-screen-stop-button"
            >
              Stop sharing
            </button>
          )}
        </div>
      </div>

      {activeTab === 'screen' && (
        <div className="study-screen-viewport">
          {stream ? (
            <video
              ref={videoRef}
              className="study-screen-video"
              muted
              autoPlay
              playsInline
              data-testid="study-screen-video"
            />
          ) : (
            <p className="muted-text" style={{ padding: '2rem', textAlign: 'center' }}>
              Connecting shared screen stream…
            </p>
          )}
          {playBlocked && (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={() => void videoRef.current?.play().then(() => setPlayBlocked(false)).catch(() => undefined)}
            >
              Resume screen video
            </button>
          )}
        </div>
      )}

      {tabAudioStream && (
        <>
          <audio ref={audioRef} autoPlay playsInline hidden />
          {audioBlocked && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => void audioRef.current?.play().then(() => setAudioBlocked(false)).catch(() => undefined)}
            >
              Enable shared tab audio
            </button>
          )}
        </>
      )}
    </section>
  );
}
