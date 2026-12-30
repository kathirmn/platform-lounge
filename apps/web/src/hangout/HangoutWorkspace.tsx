import { Suspense, lazy, useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { SquadStore, reactions, type SocialKind, type PeerInfo } from '@platform-lounge/protocol';
import { watchScreen, type StudyPeerConnection, type Route } from '@platform-lounge/rtc';
import { RouteBadge } from '../room/RouteBadge';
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
  routes: Record<string, Route>;
  muted: boolean;
  presenter: string | null;
  connected: boolean;
  speakingByPeer?: Readonly<Record<string, boolean>>;
  raisedHands?: Readonly<Record<string, boolean>>;
  voiceMasterVolume?: number;
  onVoiceMasterVolumeChange?: (volume: number) => void;
  claim(active: boolean): boolean;
  onFace(active: boolean): void;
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
  routes,
  muted,
  presenter,
  speakingByPeer = {},
  raisedHands = {},
  voiceMasterVolume = 1,
  onVoiceMasterVolumeChange,
  claim,
  connected,
  onFace,
}: Props) {
  const [store] = useState(() => new SquadStore());
  const [, refresh] = useReducer(n => n + 1, 0);
  const [draft, setDraft] = useState('');
  const [floating, setFloating] = useState<Record<string,string>>({});
  const timers = useRef(new Set<number>());
  const camera = useRef<MediaStream | null>(null);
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

  const stopCamera = useCallback(() => {
    camera.current?.getTracks().forEach(t => { t.onended = null; t.stop(); });
    camera.current = null;
    onFace(false);
    refresh();
  }, [onFace]);

  useLayoutEffect(() => {
    if (!connected) return;
    const generation = epoch.current;
    const pending = timers.current;
    return () => {
      epoch.current = generation + 1;
      stopCamera();
      stopScreen(false);
      links.forEach(pc => pc.hangout.setFace(null, true));
      store.clear();
      pending.forEach(clearTimeout);
      pending.clear();
      setFloating({});
      setBusy(false);
      setDraft('');
    };
  }, [connected, links, stopCamera, stopScreen, store]);

  const face = camera.current;
  const screen = display.current;
  useLayoutEffect(() => {
    if (!connected) return;
    if (presenter && presenter !== me && screen) stopScreen(false);
    const current = Array.from(links);
    for (const [id, pc] of current) {
      pc.enableHangout();
      const link = pc.hangout;
      link.onChange = refresh;
      link.onSocial = (kind, raw) => accept(id, kind, raw);
      link.setFace(face?.getVideoTracks()[0] ?? null, muted);
      link.setDisplay(presenter === me ? screen : null);
    }
    return () => {
      for (const [, pc] of current) {
        pc.hangout.onChange = undefined;
        pc.hangout.onSocial = undefined;
      }
    };
  }, [states, peers, links, presenter, me, connected, muted, face, screen, accept, stopScreen]);

  async function start(isScreen: boolean) {
    const generation = epoch.current;
    setBusy(true);
    setNotice('');
    try {
      const stream = isScreen
        ? await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: hint === 'motion' ? 30 : 10 } }, audio: true })
        : await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 },
          height: { ideal: 360 }, frameRate: { ideal: 15, max: 24 } }, audio: false });
      const track = stream.getVideoTracks()[0];
      if (!track || generation !== epoch.current || track.readyState === 'ended' || (isScreen && !claim(true))) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      if (isScreen) {
        display.current = stream;
        setLocalWatchStreaming(false);
        track.contentHint = hint;
        releaseScreen.current = watchScreen(stream, () => {
          releaseScreen.current = null;
          stopScreen();
        });
      } else {
        camera.current = stream;
        track.onended = stopCamera;
        onFace(true);
      }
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
      <button className="btn btn-primary" disabled={!face && (busy || !connected)}
        onClick={() => face ? stopCamera() : void start(false)}>{face ? 'Camera off' : 'Turn on camera'}</button>
      <button className="btn btn-secondary" disabled={!screen && (!supported || !!presenter || busy || !connected)}
        onClick={() => screen ? stopScreen() : void start(true)}>{screen && !localWatchStreaming ? 'Stop sharing' : 'Share screen / tab'}</button>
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
    <div className={presenter ? 'squad rail' : 'squad'}>
      {peers.map(p => {
        const self = p.peerId === me;
        const link = links.get(p.peerId)?.hangout;
        const video = self ? face : link?.remote.face && link.stream('face');
        const speaking = Boolean(speakingByPeer[p.peerId]);
        const handRaised = Boolean(raisedHands[p.peerId]);
        return <article key={p.peerId} data-testid="face-tile" className={speaking ? 'speaking-active' : undefined}>
          {video ? <Playback stream={video}/> : <b>{p.nickname.slice(0,2).toUpperCase()}</b>}
          <footer>{p.nickname} · {(self ? muted : link?.remote.muted ?? true) ? 'Muted' : 'Mic on'}
            {speaking && <> · <span className="badge badge-success">Speaking</span></>}
            {handRaised && <> · <span className="badge badge-warning" data-testid="hangout-hand-badge">Hand raised</span></>}
            {!self && <> · <RouteBadge route={routes[p.peerId]}/></>}</footer>
        </article>;
      })}
    </div>
    <div className="action-row">{reactions.map(r =>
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
    </form>
  </section>;
}
