import { useEffect, useRef, useState } from 'react';

const POLL_INTERVAL_MS = 150;
const SPEAK_ON_RMS = 0.032;
const SPEAK_OFF_RMS = 0.018;
const HOLD_TICKS = 3;

interface MonitoredStream {
  readonly stream: MediaStream;
  readonly source: MediaStreamAudioSourceNode;
  readonly analyser: AnalyserNode;
  readonly samples: Uint8Array<ArrayBuffer>;
  speaking: boolean;
  quietTicks: number;
}

function createAudioContextSafe(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Lightweight Web Audio AnalyserNode active-speaker detector with RMS hysteresis.
 * Gracefully no-ops if AudioContext is unavailable or suspended, and disconnects/closes
 * all nodes cleanly when peers disconnect or the room is left.
 */
export function useAudioActivity(params: {
  readonly enabled: boolean;
  readonly localPeerId: string | null;
  readonly localStream: MediaStream | null;
  readonly localMuted: boolean;
  readonly remoteStreams: Readonly<Record<string, MediaStream>>;
}): Readonly<Record<string, boolean>> {
  const { enabled, localPeerId, localStream, localMuted, remoteStreams } = params;
  const [speakingByPeer, setSpeakingByPeer] = useState<Record<string, boolean>>({});
  const ctxRef = useRef<AudioContext | null>(null);
  const nodesRef = useRef<Map<string, MonitoredStream>>(new Map());

  useEffect(() => {
    const tearDownAll = () => {
      for (const entry of nodesRef.current.values()) {
        try {
          entry.source.disconnect();
          entry.analyser.disconnect();
        } catch {
          // Ignore disconnect errors on already-closed nodes.
        }
      }
      nodesRef.current.clear();
      const ctx = ctxRef.current;
      ctxRef.current = null;
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    };

    if (!enabled) {
      tearDownAll();
      setSpeakingByPeer({});
      return;
    }

    const desired = new Map<string, MediaStream>();
    if (localPeerId && localStream && !localMuted && localStream.getAudioTracks().length > 0) {
      desired.set(localPeerId, localStream);
    }
    for (const [peerId, stream] of Object.entries(remoteStreams)) {
      if (stream.getAudioTracks().length > 0) {
        desired.set(peerId, stream);
      }
    }

    if (desired.size === 0) {
      tearDownAll();
      setSpeakingByPeer((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }

    let ctx = ctxRef.current;
    if (!ctx || ctx.state === 'closed') {
      ctx = createAudioContextSafe();
      ctxRef.current = ctx;
    }
    if (!ctx) {
      return;
    }

    // Remove streams no longer active.
    for (const [peerId, entry] of nodesRef.current.entries()) {
      if (desired.get(peerId) !== entry.stream) {
        try {
          entry.source.disconnect();
          entry.analyser.disconnect();
        } catch {
          // Ignore.
        }
        nodesRef.current.delete(peerId);
      }
    }

    // Attach newly active streams.
    for (const [peerId, stream] of desired.entries()) {
      if (nodesRef.current.has(peerId)) continue;
      try {
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);
        const samples = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        nodesRef.current.set(peerId, {
          stream,
          source,
          analyser,
          samples,
          speaking: false,
          quietTicks: 0,
        });
      } catch {
        // Ignore streams that cannot be attached in this browser.
      }
    }

    const timer = window.setInterval(() => {
      const activeCtx = ctxRef.current;
      if (!activeCtx || activeCtx.state !== 'running') {
        return;
      }
      const next: Record<string, boolean> = {};
      let changed = false;

      for (const [peerId, entry] of nodesRef.current.entries()) {
        entry.analyser.getByteTimeDomainData(entry.samples);
        let sumSq = 0;
        for (let i = 0; i < entry.samples.length; i += 1) {
          const normalized = ((entry.samples[i] ?? 128) - 128) / 128;
          sumSq += normalized * normalized;
        }
        const rms = Math.sqrt(sumSq / entry.samples.length);

        const prevSpeaking = entry.speaking;
        if (entry.speaking) {
          if (rms < SPEAK_OFF_RMS) {
            entry.quietTicks += 1;
            if (entry.quietTicks >= HOLD_TICKS) {
              entry.speaking = false;
              entry.quietTicks = 0;
            }
          } else {
            entry.quietTicks = 0;
          }
        } else if (rms >= SPEAK_ON_RMS) {
          entry.speaking = true;
          entry.quietTicks = 0;
        }

        if (entry.speaking !== prevSpeaking) {
          changed = true;
        }
        if (entry.speaking) {
          next[peerId] = true;
        }
      }

      if (changed) {
        setSpeakingByPeer(next);
      }
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [enabled, localMuted, localPeerId, localStream, remoteStreams]);

  // Final cleanup on unmount.
  useEffect(() => {
    const nodes = nodesRef.current;
    return () => {
      for (const entry of nodes.values()) {
        try {
          entry.source.disconnect();
          entry.analyser.disconnect();
        } catch {
          // Ignore.
        }
      }
      nodes.clear();
      const ctx = ctxRef.current;
      ctxRef.current = null;
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    };
  }, []);

  return speakingByPeer;
}

/**
 * Plays a gentle synthesized completion chime via Web Audio API (zero external audio files).
 */
export function playTimerChime(): void {
  const ctx = createAudioContextSafe();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.38);
    });
    window.setTimeout(() => {
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    }, 1000);
  } catch {
    if (ctx.state !== 'closed') {
      void ctx.close().catch(() => undefined);
    }
  }
}
