import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { watchScreen, type StudyPeerConnection } from '@platform-lounge/rtc';

export type ScreenContentHint = 'detail' | 'motion';

export interface UseStudyScreenShareOptions {
  readonly activePeerId: string | null;
  readonly presenter: string | null;
  readonly links: Map<string, StudyPeerConnection>;
  readonly peerStates: Record<string, string>;
  readonly connected: boolean;
  readonly isStudyMode: boolean;
  readonly liveDeskActive: boolean;
  readonly onBeforeStartScreenShare?: () => void;
  readonly claim: (active: boolean) => boolean;
}

export function isDisplayMediaSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  );
}

/**
 * Pure mutual-exclusion predicate: Study Mode allows at most one featured stream
 * (Screen Share OR Live Desk Camera), and Screen Share must stop when leaving Study Mode
 * or losing room connection.
 */
export function shouldReleaseStudyScreenShare(params: {
  readonly localSharing: boolean;
  readonly isStudyMode: boolean;
  readonly connected: boolean;
  readonly liveDeskActive: boolean;
  readonly presenter: string | null;
  readonly activePeerId: string | null;
}): boolean {
  if (!params.localSharing) return false;
  if (!params.isStudyMode || !params.connected) return true;
  if (params.liveDeskActive) return true;
  if (params.presenter && params.activePeerId && params.presenter !== params.activePeerId) {
    return true;
  }
  return false;
}

export function useStudyScreenShare({
  activePeerId,
  presenter,
  links,
  peerStates,
  connected,
  isStudyMode,
  liveDeskActive,
  onBeforeStartScreenShare,
  claim,
}: UseStudyScreenShareOptions) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const displayRef = useRef<MediaStream | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);
  const [contentHint, setContentHintState] = useState<ScreenContentHint>('detail');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = isDisplayMediaSupported();

  const stopScreenShare = useCallback(
    (releaseStage = true) => {
      const hadLocal = Boolean(displayRef.current);
      if (releaseRef.current) {
        releaseRef.current();
        releaseRef.current = null;
      } else if (displayRef.current) {
        for (const t of displayRef.current.getTracks()) {
          t.onended = null;
          t.stop();
        }
      }
      displayRef.current = null;
      links.forEach((pc) => pc.hangout.setDisplay(null));
      if (releaseStage && hadLocal) {
        claim(false);
      }
      if (hadLocal) {
        refresh();
      }
    },
    [claim, links]
  );

  // Mutual exclusion with Live Desk, mode switch, disconnect, or another presenter taking stage.
  useEffect(() => {
    if (
      shouldReleaseStudyScreenShare({
        localSharing: Boolean(displayRef.current),
        isStudyMode,
        connected,
        liveDeskActive,
        presenter,
        activePeerId,
      })
    ) {
      stopScreenShare(liveDeskActive);
    }
  }, [activePeerId, connected, isStudyMode, liveDeskActive, presenter, stopScreenShare]);

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      stopScreenShare(false);
    };
  }, [stopScreenShare]);

  // Bind display stream & remote screen reception lazily ONLY when a screen share is active in Study Mode.
  useEffect(() => {
    if (!isStudyMode || !connected) return;
    const localStream = displayRef.current;
    const active = Boolean(localStream) || Boolean(presenter);
    if (!active) return;

    const current = Array.from(links.entries());
    const previousHandlers = new Map<StudyPeerConnection, (() => void) | undefined>();
    for (const [, pc] of current) {
      pc.enableHangout();
      const prev = pc.hangout.onChange;
      previousHandlers.set(pc, prev);
      pc.hangout.onChange = () => {
        prev?.();
        refresh();
      };
      if (localStream && presenter === activePeerId) {
        pc.hangout.setDisplay(localStream);
      } else if (!localStream) {
        pc.hangout.setDisplay(null);
      }
    }
    return () => {
      for (const [, pc] of current) {
        pc.hangout.onChange = previousHandlers.get(pc);
      }
    };
  }, [activePeerId, connected, isStudyMode, links, peerStates, presenter]);

  const startScreenShare = useCallback(async () => {
    if (!supported || !connected || !isStudyMode || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Enforce mutual exclusion: stop Live Desk & phone torch before starting screen share.
      onBeforeStartScreenShare?.();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: contentHint === 'motion' ? 30 : 10 } },
        audio: true,
      });
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      if (!claim(true)) {
        stream.getTracks().forEach((t) => t.stop());
        setError('Could not claim the screen share stage. Try again once connected.');
        return;
      }
      track.contentHint = contentHint;
      displayRef.current = stream;
      releaseRef.current = watchScreen(stream, () => {
        releaseRef.current = null;
        stopScreenShare(true);
      });
      links.forEach((pc) => {
        pc.enableHangout();
        pc.hangout.setDisplay(stream);
      });
      refresh();
    } catch {
      setError('Screen sharing was cancelled or unavailable. Check browser permissions and try again.');
    } finally {
      setBusy(false);
    }
  }, [busy, claim, connected, contentHint, isStudyMode, links, onBeforeStartScreenShare, stopScreenShare, supported]);

  const setContentHint = useCallback((next: ScreenContentHint) => {
    setContentHintState(next);
    const track = displayRef.current?.getVideoTracks()[0];
    if (!track) return;
    track.contentHint = next;
    if (typeof track.applyConstraints === 'function') {
      void track
        .applyConstraints({ frameRate: { ideal: next === 'motion' ? 30 : 10 } })
        .catch(() => undefined);
    }
  }, []);

  const isLocalSharing = Boolean(displayRef.current);
  const remoteLink =
    isStudyMode && presenter && presenter !== activePeerId
      ? links.get(presenter)?.hangout
      : undefined;
  const activeStream = isLocalSharing
    ? displayRef.current
    : (remoteLink?.stream('screen') ?? null);
  const remoteTabAudioStream = remoteLink?.stream('tab') ?? null;

  return {
    supported,
    busy,
    error,
    contentHint,
    isLocalSharing,
    isAnyoneSharing: isStudyMode && Boolean(presenter),
    activeStream,
    remoteTabAudioStream,
    startScreenShare,
    stopScreenShare,
    setContentHint,
  };
}
