import { useEffect, useRef, useState } from 'react';

interface DeskVideoProps {
  readonly stream: MediaStream;
  readonly rotation: number;
  readonly testId: string;
}

/** Muted, video-only playback of a desk camera. */
export function DeskVideo({ stream, rotation, testId }: DeskVideoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const el = videoRef.current!;
    el.srcObject = stream;
    void el.play().catch((error: DOMException) => {
      if (error.name !== 'AbortError') setBlocked(true);
    });
    return () => {
      el.srcObject = null;
    };
  }, [stream]);

  return (
    <>
      <div className="viewfinder-box">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onPlaying={() => setBlocked(false)}
          className="viewfinder-video"
          style={{ transform: `rotate(${rotation}deg)` }}
          data-testid={testId}
        />
      </div>
      {blocked && (
        <button
          type="button"
          className="btn btn-secondary btn-compact"
          onClick={() => void videoRef.current?.play().catch(() => undefined)}
        >
          Play video
        </button>
      )}
    </>
  );
}
