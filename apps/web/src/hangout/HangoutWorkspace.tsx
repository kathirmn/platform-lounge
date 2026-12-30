import { Suspense, lazy, useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { SquadStore, reactions, type SocialKind, type PeerInfo } from '@platform-lounge/protocol';
import { watchScreen, type StudyPeerConnection } from '@platform-lounge/rtc';

import './hangout.css';

const WatchTogetherStage = lazy(() =>
  import('./WatchTogetherStage').then((m) => ({ default: m.WatchTogetherStage }))
);

interface Props {
  me: string;
  isHost?: boolean;
  peers: readonly PeerInfo[];
  links: Map<string, StudyPeerConnection>;
  states: Record<string, string>;
  presenter: string | null;
  connected: boolean;
  speakingByPeer?: Readonly<Record<string, boolean>>;
  voiceMasterVolume?: number;
  onVoiceMasterVolumeChange?: (volume: number) => void;
  claim(active: boolean): boolean;

}

function Playback({ stream, audio = false }: { stream: MediaStream; audio?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  function play() {
    void ref.current?.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
  }
  useLayoutEffect(() => {
    const video = ref.current!;
    video.srcObject = stream;
    play();
    return () => { video.srcObject = null; };
  }, [stream]);
  return <>
    <video ref={ref} muted={!audio} autoPlay playsInline hidden={audio} onLoadedMetadata={play} />
    {blocked && <button onClick={play}>Resume {audio ? 'tab audio' : 'video'}</button>}
  </>;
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
  claim,
  connected,

}: Props) {
  const [store] = useState(() => new SquadStore());
  const [, refresh] = useReducer(n => n + 1, 0);
  const [draft, setDraft] = useState('');
  const [floating, setFloating] = useState<Record<string,string>>({});
  const timers = useRef(new Set<number>());
  const display = useRef<MediaStream | null>(null);
  const releaseScreen = useRef<(() => void) | null>(null);
  const epoch = useRef(0);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('motion');
  const [notice, setNotice] = useState('');
  const [localWatchStreaming, setLocalWatchStreaming] = useState(false);
  const supported = !!navigator.mediaDevices?.getDisplayMedia;

  const accept = useCallback((id: string, kind: SocialKind, raw: unknown) => {
    const frame = store.accept(id, kind, raw);
    if (!frame) return false;
    if (kind === 'hangout-chat') refresh();
    else {
      const key = id + ':' + frame.messageId;
      setFloating(prev => ({ ...prev, [key]: frame.text }));
      const timer = window.setTimeout(() => {
        timers.current.delete(timer);
        setFloating(prev => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }, 2200);
      timers.current.add(timer);
    }
    return true;
  }, [store]);

  const send = useCallback((kind: SocialKind, text: string) => {
    const raw = JSON.stringify({ v: 1, messageId: crypto.randomUUID(), text, sentAt: Date.now() });
    if (!accept(me, kind, raw)) {
      setNotice('Please wait a few seconds before sending more.');
      return;
    }
    links.forEach(pc => pc.hangout.send(kind, raw));
    if (kind === 'hangout-chat') setDraft('');
    setNotice('');
  }, [accept, links, me]);

  const stopScreen = useCallback((release = true) => {
    if (!display.current) return;
    releaseScreen.current?.();
    releaseScreen.current = null;
    display.current = null;
    setLocalWatchStreaming(false);
    links.forEach(pc => pc.hangout.setDisplay(null));
    if (release) claim(false);
    refresh();
  }, [links, claim]);

  const startLocalWatchStream = useCallback((stream: MediaStream): boolean => {
    if (display.current) stopScreen(false);
    if (!claim(true)) return false;
    display.current = stream;
    setLocalWatchStreaming(true);
    releaseScreen.current = watchScreen(stream, () => {
      releaseScreen.current = null;
      stopScreen(true);
    });
    links.forEach(pc => pc.hangout.setDisplay(stream));
    refresh();
    return true;
  }, [claim, links, stopScreen]);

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

  async function start() {
    const generation = epoch.current;
    setBusy(true);
    setNotice('');
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: hint === 'motion' ? 30 : 10 } }, audio: true });
      const track = stream.getVideoTracks()[0];
      if (!track || generation !== epoch.current || track.readyState === 'ended' || !claim(true)) {
        stream.getTracks().forEach(t => t.stop());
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
      if (generation === epoch.current) setNotice('Capture cancelled or unavailable. Check browser permissions and try again.');
    } finally {
      if (generation === epoch.current) setBusy(false);
    }
  }

  const featured = presenter && links.get(presenter)?.hangout;
  const main = presenter === me ? screen : featured && featured.stream('screen');
  const tab = featured && featured.stream('tab');
  const showScreenStage = Boolean(presenter) && !localWatchStreaming;

  return <section className="lounge">
    <div className="action-row">
      <button className="btn btn-secondary" disabled={!screen && (!supported || !!presenter || busy || !connected)}
        onClick={() => screen ? stopScreen() : void start()}>{screen && !localWatchStreaming ? 'Stop sharing' : 'Share screen / tab'}</button>
      <select aria-label="Screen quality" value={hint} disabled={busy} onChange={e => {
        const value = e.target.value;
        setHint(value);
        const track = screen?.getVideoTracks()[0];
        if (!track) return;
        track.contentHint = value;
        void track.applyConstraints({ frameRate: { ideal: value === 'motion' ? 30 : 10 } }).catch(() => undefined);
      }}>
        <option value="motion">Smooth video (Watch-along)</option>
        <option value="detail">Sharp text / code</option>
      </select>
    </div>
    {!supported && <p>To share a screen or tab, join from a supported desktop browser. You can still watch here.</p>}
    {notice && <p role="status">{notice}</p>}
    {showScreenStage && <div className="featured"><strong>SHARING SCREEN</strong>
      {main && <Playback stream={main}/>}
      {tab && <Playback stream={tab} audio/>}
    </div>}
    {!showScreenStage && (
      <Suspense fallback={<p className="muted-text">Loading Watch Together…</p>}>
        <WatchTogetherStage
          me={me}
          isHost={isHost}
          peers={peers}
          links={links}
          states={states}
          connected={connected}
          speakingByPeer={speakingByPeer}
          chatMessages={store.messages}
          floatingReactions={floating}
          onSendReaction={(emoji) => send('hangout-reaction', emoji)}
          onSendChat={(text) => send('hangout-chat', text)}
          voiceMasterVolume={voiceMasterVolume}
          onVoiceMasterVolumeChange={(vol) => onVoiceMasterVolumeChange?.(vol)}
          onStartLocalVideoStream={startLocalWatchStream}
          onStopLocalVideoStream={() => stopScreen(true)}
          remoteLocalStream={featured ? featured.stream('screen') ?? null : null}
          remoteLocalAudioStream={tab || null}
        />
      </Suspense>
    )}
    <aside className="chat-drawer">
    <div className="segments">
      <button onClick={() => document.querySelector('[aria-label="Squad message"]')?.scrollIntoView()}>Chat</button>
      <button onClick={() => {
        if (!document.querySelector('.watch-queue-drawer')) document.querySelector<HTMLButtonElement>('[data-testid=watch-queue-toggle]')?.click();
        requestAnimationFrame(() => document.querySelector('.watch-queue-drawer')?.scrollIntoView({block:'center'}));
      }}>Up Next</button>
      <button onClick={() => document.querySelector('.watch-source-bar, .watch-header')?.scrollIntoView({block:'center'})}>Source</button>
    </div>
    <div className="action-row reactions">{reactions.map(r =>
      <button key={r} disabled={!connected} onClick={() => send('hangout-reaction', r)}>{r}</button>)}</div>
    <div className="floaters">{Object.entries(floating).map(([key, r]) =>
      <span key={key} data-testid="floating">{r}</span>)}</div>
    <h3>Squad chat</h3>
    <div role="log" ref={node => { if (node) node.scrollTop = node.scrollHeight; }}>
      {store.messages.map(m => <div key={m.sender + ':' + m.messageId}>
        <strong>{peers.find(p => p.peerId === m.sender)?.nickname ?? 'Former member'} </strong><span>{m.text}</span>
      </div>)}
    </div>
    <form className="action-row" onSubmit={e => { e.preventDefault(); send('hangout-chat', draft); }}>
      <input aria-label="Squad message" placeholder="Message the squad" maxLength={500}
        value={draft} onChange={e => setDraft(e.target.value)}/>
      <button className="btn btn-primary" disabled={!connected || !draft.trim()}>Send</button>
    </form></aside>
  </section>;
}
