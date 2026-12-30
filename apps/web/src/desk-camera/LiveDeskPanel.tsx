import { useCallback, useEffect, useRef, useState } from 'react';
import type { DisplayRotation } from '@platform-lounge/ink';
import { liveDeskConstraints } from '@platform-lounge/rtc';
import type { LiveDeskSource, OwnLiveDesk, RemoteLiveDesk } from '../room/useStudyRoomRtc';
import { DeskVideo } from './DeskVideo';

export type StartLiveDesk = (
  source: LiveDeskSource,
  track: MediaStreamTrack,
  rotation: DisplayRotation
) => string | null;

interface LiveDeskPanelProps {
  readonly live: OwnLiveDesk | null;
  readonly notice: string | null;
  readonly remote: RemoteLiveDesk | null;
  readonly remoteStream: MediaStream | null;
  readonly canStart: boolean;
  readonly onStart: StartLiveDesk;
  readonly onStop: (notice?: string) => void;
}

export const LIVE_DESK_NOTE = 'Low-FPS detail mode — very fast blinking LEDs may be missed';

export function LiveDeskPanel({
  live,
  notice,
  remote,
  remoteStream,
  canStart,
  onStart,
  onStop,
}: LiveDeskPanelProps) {
  const [asking, setAsking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mountedRef = useRef(true);
  const ownCameraLive = live?.source === 'camera';

  const releaseCamera = useCallback(() => {
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    setStream(null);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      releaseCamera();
    };
  }, [releaseCamera]);

  // Whatever ended the live desk, this device's camera goes off with it.
  useEffect(() => {
    if (!ownCameraLive) releaseCamera();
  }, [ownCameraLive, releaseCamera]);

  useEffect(() => {
    if (!ownCameraLive) return;
    const onHidden = () => {
      if (document.visibilityState === 'hidden') {
        onStop('Live desk stopped because this page went into the background. Start it again when you are ready.');
      }
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [onStop, ownCameraLive]);

  const captureHeight = live?.captureHeight ?? 720;
  useEffect(() => {
    if (!stream) return;
    void stream
      .getVideoTracks()[0]
      ?.applyConstraints(liveDeskConstraints(captureHeight))
      .catch(() => undefined);
  }, [captureHeight, stream]);

  const startCamera = async () => {
    setOpening(true);
    setError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('unavailable');
      }
      const opened = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, ...liveDeskConstraints(720) },
        audio: false,
      });
      if (!mountedRef.current || document.visibilityState === 'hidden') {
        for (const track of opened.getTracks()) track.stop();
        return;
      }
      const refused = onStart('camera', opened.getVideoTracks()[0]!, 0);
      if (refused) {
        for (const track of opened.getTracks()) track.stop();
        setError(refused);
        return;
      }
      streamRef.current = opened;
      setStream(opened);
      setAsking(false);
    } catch (err) {
      setError(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow Camera in your browser’s site settings and try again, or share a photo instead.'
          : 'Could not open this camera. Close other apps that use it and try again, or share a photo instead.'
      );
    } finally {
      setOpening(false);
    }
  };

  return (
    <section className="live-desk-panel" aria-labelledby="live-desk-heading" data-testid="live-desk-panel">
      <div className="panel-header">
        <h2 id="live-desk-heading" className="section-title">
          Live desk
        </h2>
        {(live || remote) && (
          <span className="badge badge-live" role="status" data-testid="live-desk-indicator">
            LIVE DESK
          </span>
        )}
      </div>

      {remote && !live && (
        <>
          <p className="panel-note">{remote.nickname} is sharing a live desk.</p>
          {remote.paused ? (
            <p className="feedback" role="status" data-testid="live-desk-paused">
              Video is paused on your connection to keep voice clear. Ask {remote.nickname} for a
              still page.
            </p>
          ) : remoteStream ? (
            <DeskVideo stream={remoteStream} rotation={remote.rotation} testId="live-desk-video" />
          ) : (
            <p className="panel-note">Connecting video…</p>
          )}
        </>
      )}

      {live && (
        <>
          <p className="panel-note">
            Classmates can see your {live.source === 'phone' ? 'paired phone' : 'camera'} now.
          </p>
          {stream && <DeskVideo stream={stream} rotation={0} testId="live-desk-self-video" />}
          {live.pausedNames.length > 0 && (
            <p className="feedback" role="status" data-testid="live-desk-paused-peers">
              Paused for {live.pausedNames.join(', ')} to keep voice clear. Share a still page with
              them.
            </p>
          )}
        </>
      )}

      {(live || remote) && (
        <p className="muted-text" data-testid="live-desk-note">
          {LIVE_DESK_NOTE}
        </p>
      )}

      {ownCameraLive && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onStop()}
          data-testid="stop-camera-live-desk-button"
        >
          Stop live desk
        </button>
      )}

      {!live && !remote && (
        <>
          <p className="panel-note">
            Shared pages use the least data. Go live only when classmates need to see your desk
            move. Use your paired phone below, or this device.
          </p>
          {asking ? (
            <div data-testid="live-desk-consent">
              <p>
                Everyone in this room will see this device&apos;s camera until you stop. Your
                microphone does not change.
              </p>
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={opening || !canStart}
                  onClick={() => void startCamera()}
                  data-testid="confirm-camera-live-desk-button"
                >
                  {opening ? 'Opening camera…' : 'Start live desk'}
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setAsking(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!canStart}
              onClick={() => setAsking(true)}
              data-testid="use-camera-live-desk-button"
            >
              Use this device&apos;s camera
            </button>
          )}
        </>
      )}

      {notice && !live && (
        <p className="feedback" role="status" data-testid="live-desk-notice">
          {notice}
        </p>
      )}
      {error && (
        <p className="feedback feedback-error" role="alert" data-testid="live-desk-error">
          {error}
        </p>
      )}
    </section>
  );
}
