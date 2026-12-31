import { Suspense, lazy, useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { SquadStore, type PeerInfo, type SocialKind } from '@platform-lounge/protocol';
import { watchScreen, type StudyPeerConnection } from '@platform-lounge/rtc';
import type { HangoutDrawerTab } from '../shell/roomUiReducer';
import './hangout.css';

const WatchTogetherStage = lazy(() =>
  import('./WatchTogetherStage').then((m) => ({ default: m.WatchTogetherStage }))
);

interface Props {
  readonly me: string;
  readonly isHost?: boolean;
  readonly peers: readonly PeerInfo[];
  readonly links: Map<string, StudyPeerConnection>;
  readonly states: Record<string, string>;
  readonly presenter: string | null;
  readonly connected: boolean;
  readonly speakingByPeer?: Readonly<Record<string, boolean>>;
  readonly voiceMasterVolume?: number;
  readonly onVoiceMasterVolumeChange?: (volume: number) => void;
  readonly activeTab: HangoutDrawerTab;
  readonly drawerOpen: boolean;
  readonly onSelectTab: (tab: HangoutDrawerTab) => void;
  readonly onCloseDrawer: () => void;
  readonly claim: (active: boolean) => boolean;
}

export function HangoutWorkspace({
  me,
  isHost = false,
  peers,
  links,
  states,
  presenter,
  speakingByPeer = {},
  voiceMasterVolume = 1,
  onVoiceMasterVolumeChange,
  activeTab,
  drawerOpen,
  onSelectTab,
  onCloseDrawer,
  claim,
  connected,
}: Props) {
  const [store] = useState(() => new SquadStore());
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [draft, setDraft] = useState('');
  const [floating, setFloating] = useState<Record<string, string>>({});
  const timers = useRef(new Set<number>());
  const display = useRef<MediaStream | null>(null);
  const releaseScreen = useRef<(() => void) | null>(null);
  const epoch = useRef(0);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('motion');
  const [notice, setNotice] = useState('');
  const [localWatchStreaming, setLocalWatchStreaming] = useState(false);
  const supported = Boolean(navigator.mediaDevices?.getDisplayMedia);

  const accept = useCallback(
    (id: string, kind: SocialKind, raw: unknown) => {
      const frame = store.accept(id, kind, raw);
      if (!frame) return false;
      if (kind === 'hangout-chat') refresh();
      else {
        const key = `${id}:${frame.messageId}`;
        setFloating((prev) => ({ ...prev, [key]: frame.text }));
        const timer = window.setTimeout(() => {
          timers.current.delete(timer);
          setFloating((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }, 2200);
        timers.current.add(timer);
      }
      return true;
    },
    [store]
  );

  const send = useCallback(
    (kind: SocialKind, text: string) => {
      const raw = JSON.stringify({
        v: 1,
        messageId: crypto.randomUUID(),
        text,
        sentAt: Date.now(),
      });
      if (!accept(me, kind, raw)) {
        setNotice('Please wait a few seconds before sending more.');
        return;
      }
      links.forEach((pc) => pc.hangout.send(kind, raw));
      if (kind === 'hangout-chat') setDraft('');
      setNotice('');
    },
    [accept, links, me]
  );

  const stopScreen = useCallback(
    (release = true) => {
      if (!display.current) return;
      releaseScreen.current?.();
      releaseScreen.current = null;
      display.current = null;
      setLocalWatchStreaming(false);
      links.forEach((pc) => pc.hangout.setDisplay(null));
      if (release) claim(false);
      refresh();
    },
    [links, claim]
  );

  const startLocalWatchStream = useCallback(
    (stream: MediaStream): boolean => {
      if (display.current) stopScreen(false);
      if (!claim(true)) return false;
      display.current = stream;
      setLocalWatchStreaming(true);
      releaseScreen.current = watchScreen(stream, () => {
        releaseScreen.current = null;
        stopScreen(true);
      });
      links.forEach((pc) => pc.hangout.setDisplay(stream));
      refresh();
      return true;
    },
    [claim, links, stopScreen]
  );

  useLayoutEffect(() => {
    if (!connected) return;
    const generation = epoch.current;
    const pending = timers.current;
    return () => {
      epoch.current = generation + 1;
      stopScreen(false);
      store.clear();
      pending.forEach(clearTimeout);
      pending.clear();
      setFloating({});
      setBusy(false);
      setDraft('');
    };
  }, [connected, links, stopScreen, store]);

  const screen = display.current;
  useLayoutEffect(() => {
    if (!connected) return;
    if (presenter && presenter !== me && screen) stopScreen(false);
    const current = Array.from(links);
    for (const [id, pc] of current) {
      pc.enableHangout();
      const link = pc.hangout;
      link.onSocial = (kind, raw) => accept(id, kind, raw);
      link.setDisplay(presenter === me ? screen : null);
    }
    return () => {
      for (const [, pc] of current) {
        pc.hangout.onSocial = undefined;
      }
    };
  }, [states, peers, links, presenter, me, connected, screen, accept, stopScreen]);

  const startScreenShare = useCallback(async () => {
    const generation = epoch.current;
    setBusy(true);
    setNotice('');
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: hint === 'motion' ? 30 : 10 } },
        audio: true,
      });
      const track = stream.getVideoTracks()[0];
      if (!track || generation !== epoch.current || track.readyState === 'ended' || !claim(true)) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      display.current = stream;
      setLocalWatchStreaming(false);
      track.contentHint = hint;
      releaseScreen.current = watchScreen(stream, () => {
        releaseScreen.current = null;
        stopScreen();
      });
      refresh();
    } catch {
      if (generation === epoch.current) {
        setNotice('Capture cancelled or unavailable. Check browser permissions and try again.');
      }
    } finally {
      if (generation === epoch.current) setBusy(false);
    }
  }, [claim, hint, stopScreen]);

  const handleScreenHintChange = useCallback(
    (value: string) => {
      setHint(value);
      const track = display.current?.getVideoTracks()[0];
      if (!track) return;
      track.contentHint = value;
      void track
        .applyConstraints({ frameRate: { ideal: value === 'motion' ? 30 : 10 } })
        .catch(() => undefined);
    },
    []
  );

  const featured = presenter ? links.get(presenter)?.hangout : undefined;
  const screenShareStream = presenter === me ? screen : (featured?.stream('screen') ?? null);
  const tabAudio = featured?.stream('tab') ?? null;
  const showScreenStage = Boolean(presenter) && !localWatchStreaming;

  return (
    <section className="lounge hangout-scene" data-testid="hangout-scene">
      <Suspense fallback={<p className="muted-text">Loading Hangout cinema…</p>}>
        <WatchTogetherStage
          me={me}
          isHost={isHost}
          peers={peers}
          links={links}
          states={states}
          connected={connected}
          speakingByPeer={speakingByPeer}
          chatMessages={store.messages}
          chatDraft={draft}
          onChatDraftChange={setDraft}
          floatingReactions={floating}
          onSendReaction={(emoji) => send('hangout-reaction', emoji)}
          onSendChat={(text) => send('hangout-chat', text)}
          voiceMasterVolume={voiceMasterVolume}
          onVoiceMasterVolumeChange={(vol) => onVoiceMasterVolumeChange?.(vol)}
          onStartLocalVideoStream={startLocalWatchStream}
          onStopLocalVideoStream={() => stopScreen(true)}
          remoteLocalStream={featured?.stream('screen') ?? null}
          remoteLocalAudioStream={tabAudio}
          screenShareActive={showScreenStage}
          isLocalScreenShare={Boolean(screen) && !localWatchStreaming}
          screenShareStream={screenShareStream}
          screenShareTabAudio={tabAudio}
          screenShareSupported={supported}
          screenShareBusy={busy}
          screenHint={hint}
          screenNotice={notice}
          onScreenHintChange={handleScreenHintChange}
          onToggleScreenShare={() => (screen ? stopScreen() : void startScreenShare())}
          activeTab={activeTab}
          drawerOpen={drawerOpen}
          onSelectTab={onSelectTab}
          onCloseDrawer={onCloseDrawer}
        />
      </Suspense>
    </section>
  );
}
