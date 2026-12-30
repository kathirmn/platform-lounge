import { useCallback, useEffect, useRef } from 'react';

interface RemoteAudioSinkProps {
  readonly peerId: string;
  readonly stream: MediaStream;
  readonly volume: number;
  readonly localMuted: boolean;
  readonly onAutoplayBlocked: (peerId: string, blocked: boolean) => void;
  readonly registerAudio: (peerId: string, el: HTMLAudioElement | null) => void;
}

function RemoteAudioSink({
  peerId,
  stream,
  volume,
  localMuted,
  onAutoplayBlocked,
  registerAudio,
}: RemoteAudioSinkProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    registerAudio(peerId, el);
    if (!el) return;
    el.srcObject = stream;
    let active = true;
    void el.play().then(
      () => active && onAutoplayBlocked(peerId, false),
      () => active && onAutoplayBlocked(peerId, true)
    );
    return () => {
      active = false;
      el.srcObject = null;
      registerAudio(peerId, null);
      onAutoplayBlocked(peerId, false);
    };
  }, [onAutoplayBlocked, peerId, registerAudio, stream]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = localMuted ? 0 : Math.max(0, Math.min(1, volume));
    el.muted = localMuted;
  }, [localMuted, volume]);

  return (
    <audio
      ref={audioRef}
      data-remote-peer={peerId}
      autoPlay
      playsInline
      data-testid={`remote-audio-${peerId}`}
    />
  );
}

export interface MediaRuntimeProps {
  readonly remoteStreams: Readonly<Record<string, MediaStream>>;
  readonly peerVolumes: Readonly<Record<string, number>>;
  readonly peerLocalMuted: Readonly<Record<string, boolean>>;
  readonly onAutoplayBlocked: (peerId: string, blocked: boolean) => void;
  readonly unlockSignal: number;
}

/**
 * Session-scoped non-visual audio runtime mounted inside RoomSessionProvider.
 * Owns all remote <audio> sinks so switching between Study, Hangout, and PrivateTime
 * never unmounts or interrupts live remote audio playback.
 */
export function MediaRuntime({
  remoteStreams,
  peerVolumes,
  peerLocalMuted,
  onAutoplayBlocked,
  unlockSignal,
}: MediaRuntimeProps) {
  const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());

  const registerAudio = useCallback((peerId: string, el: HTMLAudioElement | null) => {
    if (el) {
      audioElementsRef.current.set(peerId, el);
    } else {
      audioElementsRef.current.delete(peerId);
    }
  }, []);

  useEffect(() => {
    if (unlockSignal === 0) return;
    for (const [peerId, el] of audioElementsRef.current.entries()) {
      void el.play().then(
        () => onAutoplayBlocked(peerId, false),
        () => onAutoplayBlocked(peerId, true)
      );
    }
  }, [onAutoplayBlocked, unlockSignal]);

  const entries = Object.entries(remoteStreams);
  if (entries.length === 0) return null;

  return (
    <div className="media-runtime-sinks" aria-hidden="true" data-testid="media-runtime">
      {entries.map(([peerId, stream]) => (
        <RemoteAudioSink
          key={peerId}
          peerId={peerId}
          stream={stream}
          volume={peerVolumes[peerId] ?? 1}
          localMuted={Boolean(peerLocalMuted[peerId])}
          onAutoplayBlocked={onAutoplayBlocked}
          registerAudio={registerAudio}
        />
      ))}
    </div>
  );
}
