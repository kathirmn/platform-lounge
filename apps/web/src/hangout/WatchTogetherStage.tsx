import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MAX_WATCH_QUEUE_ITEMS,
  WATCH_PROTOCOL_VERSION,
  isSafeDirectVideoUrl,
  parseWatchMessage,
  parseYouTubeVideoId,
  reactions,
  sanitizeWatchTitle,
  type PeerInfo,
  type SocialFrame,
  type WatchControllerMode,
  type WatchDataMessage,
  type WatchQueueItem,
  type WatchSyncMessage,
} from '@platform-lounge/protocol';
import {
  ClockOffsetEstimator,
  canControlWatch,
  computeDuckedVolume,
  computeTargetMediaSec,
  evaluateDriftCorrection,
  shouldAcceptWatchSync,
  type StudyPeerConnection,
} from '@platform-lounge/rtc';
import {
  AudioLines,
  ListPlus,
  ListVideo,
  Link2,
  Maximize,
  MessageCircle,
  Minimize,
  Mic,
  MonitorUp,
  MonitorX,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SendHorizontal,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { IconButton, Row, RowGroup, SelectRow, Sheet, Slider, SliderRow } from '../ui/kit';
import type { HangoutDrawerTab } from '../shell/roomUiReducer';

const WATCH_REACTIONS = ['❤️', '😂', '🔥', '😮', '👏', '🍿'] as const;
const HEARTBEAT_INTERVAL_MS = 4000;
const DRIFT_CHECK_INTERVAL_MS = 700;
const PING_INTERVAL_MS = 5000;
const AUTO_DUCK_RELEASE_MS = 600;

export interface WatchTogetherStageProps {
  readonly me: string;
  readonly isHost: boolean;
  readonly peers: readonly PeerInfo[];
  readonly links: Map<string, StudyPeerConnection>;
  readonly states: Record<string, string>;
  readonly connected: boolean;
  readonly speakingByPeer: Readonly<Record<string, boolean>>;
  readonly chatMessages: ReadonlyArray<SocialFrame & { sender: string }>;
  readonly chatDraft: string;
  readonly onChatDraftChange: (value: string) => void;
  readonly floatingReactions: Readonly<Record<string, string>>;
  readonly onSendReaction: (emoji: string) => void;
  readonly onSendChat: (text: string) => void;
  readonly voiceMasterVolume: number;
  readonly onVoiceMasterVolumeChange: (volume: number) => void;
  readonly onStartLocalVideoStream?: (stream: MediaStream) => boolean;
  readonly onStopLocalVideoStream?: () => void;
  readonly remoteLocalStream?: MediaStream | null;
  readonly remoteLocalAudioStream?: MediaStream | null;
  /** Controlled Screen Share state & callbacks from HangoutWorkspace */
  readonly screenShareActive: boolean;
  readonly isLocalScreenShare: boolean;
  readonly screenShareStream: MediaStream | null;
  readonly screenShareTabAudio: MediaStream | null;
  readonly screenShareSupported: boolean;
  readonly screenShareBusy: boolean;
  readonly screenHint: string;
  readonly screenNotice: string;
  readonly onScreenHintChange: (hint: string) => void;
  readonly onToggleScreenShare: () => void;
  /** Controlled drawer state */
  readonly activeTab: HangoutDrawerTab;
  readonly drawerOpen: boolean;
  readonly onSelectTab: (tab: HangoutDrawerTab) => void;
  readonly onCloseDrawer: () => void;
}

function makeShortId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function formatSec(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function ScreenPlayback({ stream, audio = false }: { stream: MediaStream; audio?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  const play = useCallback(() => {
    void ref.current?.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
  }, []);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    play();
    return () => {
      video.srcObject = null;
    };
  }, [play, stream]);
  return (
    <>
      <video
        ref={ref}
        className="watch-media"
        muted={!audio}
        autoPlay
        playsInline
        hidden={audio}
        onLoadedMetadata={play}
      />
      {blocked && (
        <button type="button" className="btn btn-primary btn-compact" onClick={play}>
          Resume {audio ? 'tab audio' : 'video'}
        </button>
      )}
    </>
  );
}

export function WatchTogetherStage({
  me,
  isHost,
  peers,
  links,
  states,
  connected,
  speakingByPeer,
  chatMessages,
  chatDraft,
  onChatDraftChange,
  floatingReactions,
  onSendReaction,
  onSendChat,
  voiceMasterVolume,
  onVoiceMasterVolumeChange,
  onStartLocalVideoStream,
  onStopLocalVideoStream,
  remoteLocalStream,
  remoteLocalAudioStream,
  screenShareActive,
  isLocalScreenShare,
  screenShareStream,
  screenShareTabAudio,
  screenShareSupported,
  screenShareBusy,
  screenHint,
  screenNotice,
  onScreenHintChange,
  onToggleScreenShare,
  activeTab,
  drawerOpen,
  onSelectTab,
  onCloseDrawer,
}: WatchTogetherStageProps) {
  const [sourceInput, setSourceInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<WatchSyncMessage | null>(null);
  const [queue, setQueue] = useState<readonly WatchQueueItem[]>([]);
  const [theaterMode, setTheaterMode] = useState(false);
  const [theaterControlsHidden, setTheaterControlsHidden] = useState(false);
  const [chatOverlayOpen, setChatOverlayOpen] = useState(false);
  const [overlayChatDraft, setOverlayChatDraft] = useState('');
  const [syncStatus, setSyncStatus] = useState<'synced' | 'catching-up' | 'seeking'>('synced');
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [videoVolume, setVideoVolume] = useState(0.9);
  const [autoDuck, setAutoDuck] = useState(true);
  const [duckActive, setDuckActive] = useState(false);
  const [controllerMode, setControllerMode] = useState<WatchControllerMode>('host-only');
  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [localFileNotice, setLocalFileNotice] = useState<string | null>(null);
  const [displayTimeSec, setDisplayTimeSec] = useState(0);

  const [mixerOpen, setMixerOpen] = useState(false);
  const mixerButton = useRef<HTMLButtonElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const youtubeIframeRef = useRef<HTMLIFrameElement | null>(null);
  const clockRef = useRef(new ClockOffsetEstimator());
  const seqRef = useRef(0);
  const queueSeqRef = useRef(0);
  const syncStateRef = useRef<WatchSyncMessage | null>(null);
  syncStateRef.current = syncState;
  const queueRef = useRef<readonly WatchQueueItem[]>(queue);
  queueRef.current = queue;
  const localFileUrlRef = useRef<string | null>(null);
  localFileUrlRef.current = localFileUrl;
  const hideControlsTimerRef = useRef<number | null>(null);
  const duckReleaseTimerRef = useRef<number | null>(null);

  const canControl = canControlWatch(syncState?.controllerMode ?? controllerMode, isHost);

  // Escape exits Theater Mode cleanly.
  useEffect(() => {
    if (!theaterMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTheaterMode(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [theaterMode]);

  const anyFriendSpeaking = useMemo(() => {
    for (const [peerId, speaking] of Object.entries(speakingByPeer)) {
      if (peerId !== me && speaking) return true;
    }
    return false;
  }, [me, speakingByPeer]);

  useEffect(() => {
    if (!autoDuck) {
      setDuckActive(false);
      return;
    }
    if (anyFriendSpeaking) {
      if (duckReleaseTimerRef.current !== null) {
        window.clearTimeout(duckReleaseTimerRef.current);
        duckReleaseTimerRef.current = null;
      }
      setDuckActive(true);
    } else if (duckActive) {
      duckReleaseTimerRef.current = window.setTimeout(() => {
        duckReleaseTimerRef.current = null;
        setDuckActive(false);
      }, AUTO_DUCK_RELEASE_MS);
    }
    return () => {
      if (duckReleaseTimerRef.current !== null) {
        window.clearTimeout(duckReleaseTimerRef.current);
        duckReleaseTimerRef.current = null;
      }
    };
  }, [anyFriendSpeaking, autoDuck, duckActive]);

  const effectiveVideoVolume = computeDuckedVolume(videoVolume, duckActive, autoDuck);

  const sendYouTubeCommand = useCallback((func: string, args: unknown[] = []) => {
    const iframe = youtubeIframeRef.current;
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        JSON.stringify({ event: 'command', func, args }),
        'https://www.youtube-nocookie.com'
      );
    } catch {
      // Ignore cross-origin postMessage errors if iframe is not ready.
    }
  }, []);

  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = effectiveVideoVolume;
    if (remoteAudioRef.current) remoteAudioRef.current.volume = effectiveVideoVolume;
    if (syncState?.sourceType === 'youtube') {
      sendYouTubeCommand('setVolume', [Math.round(effectiveVideoVolume * 100)]);
    }
  }, [effectiveVideoVolume, sendYouTubeCommand, syncState?.sourceType]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || syncState?.sourceType !== 'local-stream' || localFileUrl) return;
    video.srcObject = remoteLocalStream ?? null;
    if (remoteLocalStream) {
      void video.play().then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
    }
    return () => {
      if (video.srcObject === remoteLocalStream) video.srcObject = null;
    };
  }, [localFileUrl, remoteLocalStream, syncState?.sourceType]);

  useEffect(() => {
    const audio = remoteAudioRef.current;
    if (!audio) return;
    audio.srcObject = remoteLocalAudioStream ?? null;
    if (remoteLocalAudioStream) void audio.play().catch(() => undefined);
    return () => {
      audio.srcObject = null;
    };
  }, [remoteLocalAudioStream]);

  // Clean up local Object URL (and local file stream if active) on unmount only.
  // The parent passes a new callback on each render, so it is read through a ref.
  const stopLocalStreamRef = useRef(onStopLocalVideoStream);
  stopLocalStreamRef.current = onStopLocalVideoStream;
  useEffect(() => {
    return () => {
      if (localFileUrlRef.current) {
        URL.revokeObjectURL(localFileUrlRef.current);
        localFileUrlRef.current = null;
        stopLocalStreamRef.current?.();
      }
    };
  }, []);

  const broadcastWatch = useCallback(
    (msg: WatchDataMessage) => {
      const raw = JSON.stringify(msg);
      links.forEach((pc) => {
        pc.hangout.sendWatch(raw);
      });
    },
    [links]
  );

  const emitSync = useCallback(
    (patch: Omit<WatchSyncMessage, 'v' | 'type' | 'seq' | 'anchorServerEpochMs'>) => {
      seqRef.current += 1;
      const msg: WatchSyncMessage = {
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-sync',
        seq: seqRef.current,
        anchorServerEpochMs: Date.now(),
        ...patch,
      };
      setSyncState(msg);
      setSyncStatus('synced');
      setDisplayTimeSec(msg.anchorMediaSec);
      broadcastWatch(msg);
      return msg;
    },
    [broadcastWatch]
  );

  const emitQueue = useCallback(
    (nextItems: readonly WatchQueueItem[]) => {
      queueSeqRef.current += 1;
      setQueue(nextItems);
      broadcastWatch({
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-queue',
        seq: queueSeqRef.current,
        items: nextItems,
      });
    },
    [broadcastWatch]
  );

  const applySyncToLocalPlayer = useCallback(
    (state: WatchSyncMessage, forceSeek: boolean) => {
      const estimate = clockRef.current.getEstimate();
      const targetSec = computeTargetMediaSec(state, Date.now(), estimate.offsetMs);
      setDisplayTimeSec(targetSec);

      if (state.sourceType === 'youtube') {
        sendYouTubeCommand('setPlaybackRate', [state.playbackRate]);
        if (forceSeek) sendYouTubeCommand('seekTo', [targetSec, true]);
        sendYouTubeCommand(state.playing ? 'playVideo' : 'pauseVideo');
        setSyncStatus('synced');
        return;
      }

      if (state.sourceType === 'local-stream' && !localFileUrlRef.current) {
        setSyncStatus('synced');
        return;
      }

      const video = videoRef.current;
      if (!video) return;

      const decision = evaluateDriftCorrection(
        video.currentTime || 0,
        targetSec,
        video.playbackRate || 1,
        state.playbackRate,
        forceSeek
      );
      if (decision.action === 'seek') {
        try {
          video.currentTime = decision.targetSec;
        } catch {
          // Ignore if metadata not loaded yet.
        }
        video.playbackRate = decision.playbackRate;
        setSyncStatus('synced');
      } else {
        video.playbackRate = decision.playbackRate;
        setSyncStatus(decision.status);
      }
      if (state.playing) {
        void video.play().then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
      } else {
        video.pause();
        if (Math.abs((video.currentTime || 0) - targetSec) > 0.25) {
          try {
            video.currentTime = targetSec;
          } catch {
            // Ignore seek before metadata.
          }
        }
      }
    },
    [sendYouTubeCommand]
  );

  useEffect(() => {
    if (!connected) return;
    const current = Array.from(links.entries());
    for (const [peerId, pc] of current) {
      pc.enableHangout();
      pc.hangout.onWatchOpen = () => {
        if (isHost && syncStateRef.current) {
          pc.hangout.sendWatch(JSON.stringify(syncStateRef.current));
        }
        if (isHost && queueRef.current.length > 0) {
          pc.hangout.sendWatch(
            JSON.stringify({
              v: WATCH_PROTOCOL_VERSION,
              type: 'watch-queue',
              seq: queueSeqRef.current,
              items: queueRef.current,
            })
          );
        }
      };
      pc.hangout.onWatch = (raw) => {
        const msg = parseWatchMessage(raw);
        if (!msg) return;
        switch (msg.type) {
          case 'watch-ping': {
            pc.hangout.sendWatch(
              JSON.stringify({
                v: WATCH_PROTOCOL_VERSION,
                type: 'watch-pong',
                pingId: msg.pingId,
                sentAt: msg.sentAt,
                responderNow: Date.now(),
              })
            );
            break;
          }
          case 'watch-pong': {
            clockRef.current.recordPong(msg.sentAt, msg.responderNow, Date.now());
            break;
          }
          case 'watch-queue': {
            if (shouldAcceptWatchSync(queueSeqRef.current, msg.seq)) {
              queueSeqRef.current = msg.seq;
              setQueue(msg.items);
            }
            break;
          }
          case 'watch-sync': {
            const senderIsHost = peers.find((p) => p.peerId === peerId)?.role === 'host';
            const activeControllerMode = syncStateRef.current?.controllerMode ?? controllerMode;
            if (!senderIsHost && activeControllerMode === 'host-only') return;
            if (!shouldAcceptWatchSync(seqRef.current, msg.seq)) return;
            const sourceChanged =
              syncStateRef.current?.sourceType !== msg.sourceType ||
              syncStateRef.current?.sourceId !== msg.sourceId;
            seqRef.current = msg.seq;
            setSyncState(msg);
            setControllerMode(msg.controllerMode);
            applySyncToLocalPlayer(msg, sourceChanged);
            break;
          }
        }
      };
    }
    return () => {
      for (const [, pc] of current) {
        pc.hangout.onWatch = undefined;
        pc.hangout.onWatchOpen = undefined;
      }
    };
  }, [applySyncToLocalPlayer, connected, controllerMode, isHost, links, peers, states]);

  useEffect(() => {
    if (!connected) return;
    const ping = () => {
      broadcastWatch({
        v: WATCH_PROTOCOL_VERSION,
        type: 'watch-ping',
        pingId: makeShortId('wp'),
        sentAt: Date.now(),
      });
    };
    ping();
    const id = window.setInterval(ping, PING_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [broadcastWatch, connected]);

  useEffect(() => {
    if (!connected || !syncState?.playing || !canControl) return;
    const id = window.setInterval(() => {
      const cur = syncStateRef.current;
      if (!cur || !cur.playing) return;
      const currentMediaSec =
        cur.sourceType === 'direct-url' || (cur.sourceType === 'local-stream' && localFileUrlRef.current)
          ? (videoRef.current?.currentTime ?? computeTargetMediaSec(cur, Date.now(), 0))
          : computeTargetMediaSec(cur, Date.now(), 0);
      emitSync({
        sourceType: cur.sourceType,
        sourceId: cur.sourceId,
        title: cur.title,
        playing: true,
        anchorMediaSec: currentMediaSec,
        playbackRate: cur.playbackRate,
        controllerMode: cur.controllerMode,
      });
    }, HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [canControl, connected, emitSync, syncState?.playing]);

  useEffect(() => {
    if (!syncState || syncState.sourceType !== 'direct-url') return;
    const id = window.setInterval(() => {
      const cur = syncStateRef.current;
      const video = videoRef.current;
      if (!cur || !video) return;
      const estimate = clockRef.current.getEstimate();
      const targetSec = computeTargetMediaSec(cur, Date.now(), estimate.offsetMs);
      setDisplayTimeSec(video.currentTime || targetSec);
      if (!cur.playing) return;
      const decision = evaluateDriftCorrection(
        video.currentTime || 0,
        targetSec,
        video.playbackRate || 1,
        cur.playbackRate
      );
      setSyncStatus(decision.status);
      if (decision.action === 'seek') {
        try {
          video.currentTime = decision.targetSec;
        } catch {
          // Ignore seek errors while buffering.
        }
        video.playbackRate = decision.playbackRate;
      } else {
        video.playbackRate = decision.playbackRate;
      }
    }, DRIFT_CHECK_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [syncState]);

  const bumpTheaterControls = useCallback(() => {
    setTheaterControlsHidden(false);
    if (hideControlsTimerRef.current !== null) window.clearTimeout(hideControlsTimerRef.current);
    if (theaterMode && syncState?.playing) {
      hideControlsTimerRef.current = window.setTimeout(() => setTheaterControlsHidden(true), 4000);
    }
  }, [syncState?.playing, theaterMode]);

  useEffect(() => {
    if (!theaterMode) {
      setTheaterControlsHidden(false);
      if (hideControlsTimerRef.current !== null) {
        window.clearTimeout(hideControlsTimerRef.current);
        hideControlsTimerRef.current = null;
      }
    }
  }, [theaterMode]);

  const stopLocalFileIfActive = useCallback(() => {
    if (localFileUrlRef.current) {
      URL.revokeObjectURL(localFileUrlRef.current);
      setLocalFileUrl(null);
      setLocalFileNotice(null);
      onStopLocalVideoStream?.();
    }
  }, [onStopLocalVideoStream]);

  const parseInputSource = useCallback(
    (rawUrl: string): { sourceType: 'youtube' | 'direct-url'; sourceId: string; title: string } | null => {
      const yt = parseYouTubeVideoId(rawUrl);
      if (yt) {
        return { sourceType: 'youtube', sourceId: yt, title: sanitizeWatchTitle(titleInput, `YouTube (${yt})`) };
      }
      const trimmed = rawUrl.trim();
      if (isSafeDirectVideoUrl(trimmed)) {
        return { sourceType: 'direct-url', sourceId: trimmed, title: sanitizeWatchTitle(titleInput, 'Web Video') };
      }
      return null;
    },
    [titleInput]
  );

  const handleLoadSource = () => {
    if (!canControl) {
      setSourceError('Only the host can change the video while Host-only controls are active.');
      return;
    }
    const parsed = parseInputSource(sourceInput);
    if (!parsed) {
      setSourceError('Enter a valid YouTube URL or direct HTTPS/blob video URL.');
      return;
    }
    setSourceError(null);
    stopLocalFileIfActive();
    emitSync({
      sourceType: parsed.sourceType,
      sourceId: parsed.sourceId,
      title: parsed.title,
      playing: false,
      anchorMediaSec: 0,
      playbackRate: 1,
      controllerMode,
    });
    setSourceInput('');
    setTitleInput('');
  };

  const handleAddToQueue = () => {
    const parsed = parseInputSource(sourceInput);
    if (!parsed) {
      setSourceError('Enter a valid YouTube URL or direct video URL to add to the queue.');
      return;
    }
    if (queue.length >= MAX_WATCH_QUEUE_ITEMS) {
      setSourceError(`Up Next queue is limited to ${MAX_WATCH_QUEUE_ITEMS} items.`);
      return;
    }
    setSourceError(null);
    emitQueue([
      ...queue,
      { id: makeShortId('q'), sourceType: parsed.sourceType, sourceId: parsed.sourceId, title: parsed.title },
    ]);
    onSelectTab('queue');
    setSourceInput('');
    setTitleInput('');
  };

  const handlePlayQueueItem = useCallback(
    (item: WatchQueueItem, remaining: readonly WatchQueueItem[]) => {
      if (!canControl) return;
      stopLocalFileIfActive();
      emitQueue(remaining);
      emitSync({
        sourceType: item.sourceType,
        sourceId: item.sourceId,
        title: item.title,
        playing: true,
        anchorMediaSec: 0,
        playbackRate: 1,
        controllerMode,
      });
    },
    [canControl, controllerMode, emitQueue, emitSync, stopLocalFileIfActive]
  );

  const handleSkipNext = useCallback(() => {
    if (!canControl || queue.length === 0) return;
    const [next, ...rest] = queue;
    if (next) handlePlayQueueItem(next, rest);
  }, [canControl, handlePlayQueueItem, queue]);

  const handleLocalFilePick = (file: File | undefined) => {
    if (!file || !canControl) return;
    stopLocalFileIfActive();
    const url = URL.createObjectURL(file);
    setLocalFileUrl(url);
    setSourceError(null);
    setLocalFileNotice(null);
    emitSync({
      sourceType: 'local-stream',
      sourceId: makeShortId('local'),
      title: sanitizeWatchTitle(file.name, 'Local Video'),
      playing: true,
      anchorMediaSec: 0,
      playbackRate: 1,
      controllerMode,
    });
  };

  const handleLocalVideoLoaded = () => {
    const video = videoRef.current;
    if (!video || syncState?.sourceType !== 'local-stream' || !localFileUrl) return;
    const captureFn =
      (video as HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream })
        .captureStream ??
      (video as HTMLVideoElement & { mozCaptureStream?: () => MediaStream }).mozCaptureStream;
    if (typeof captureFn !== 'function') {
      setLocalFileNotice(
        'This browser blocks captureStream() on local video files. Use "Share screen / tab" instead.'
      );
      return;
    }
    try {
      const stream = captureFn.call(video);
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) videoTrack.contentHint = 'motion';
      const ok = onStartLocalVideoStream?.(stream) ?? false;
      if (!ok) setLocalFileNotice('Could not claim stage for local video stream.');
    } catch {
      setLocalFileNotice('Browser blocked capturing this local file stream. Use "Share screen / tab" instead.');
    }
  };

  const handleTogglePlayPause = () => {
    if (!syncState || !canControl) return;
    const nextPlaying = !syncState.playing;
    const video = videoRef.current;
    const curSec =
      video && (syncState.sourceType === 'direct-url' || Boolean(localFileUrl))
        ? video.currentTime
        : computeTargetMediaSec(syncState, Date.now(), 0);
    if (video && (syncState.sourceType === 'direct-url' || Boolean(localFileUrl))) {
      if (nextPlaying) {
        void video.play().then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
      } else {
        video.pause();
      }
    } else if (syncState.sourceType === 'youtube') {
      sendYouTubeCommand(nextPlaying ? 'playVideo' : 'pauseVideo');
    }
    emitSync({
      sourceType: syncState.sourceType,
      sourceId: syncState.sourceId,
      title: syncState.title,
      playing: nextPlaying,
      anchorMediaSec: curSec,
      playbackRate: syncState.playbackRate,
      controllerMode: syncState.controllerMode,
    });
  };

  const handleSeekBy = (deltaSec: number) => {
    if (!syncState || !canControl) return;
    const video = videoRef.current;
    const baseSec =
      video && (syncState.sourceType === 'direct-url' || Boolean(localFileUrl))
        ? video.currentTime
        : computeTargetMediaSec(syncState, Date.now(), 0);
    const nextSec = Math.max(0, baseSec + deltaSec);
    if (video && (syncState.sourceType === 'direct-url' || Boolean(localFileUrl))) {
      try {
        video.currentTime = nextSec;
      } catch {
        // Ignore seek before metadata.
      }
    } else if (syncState.sourceType === 'youtube') {
      sendYouTubeCommand('seekTo', [nextSec, true]);
    }
    emitSync({
      sourceType: syncState.sourceType,
      sourceId: syncState.sourceId,
      title: syncState.title,
      playing: syncState.playing,
      anchorMediaSec: nextSec,
      playbackRate: syncState.playbackRate,
      controllerMode: syncState.controllerMode,
    });
  };

  const handleControllerModeToggle = () => {
    if (!isHost) return;
    const next: WatchControllerMode = controllerMode === 'host-only' ? 'everyone' : 'host-only';
    setControllerMode(next);
    if (syncState) {
      emitSync({
        sourceType: syncState.sourceType,
        sourceId: syncState.sourceId,
        title: syncState.title,
        playing: syncState.playing,
        anchorMediaSec: computeTargetMediaSec(syncState, Date.now(), 0),
        playbackRate: syncState.playbackRate,
        controllerMode: next,
      });
    }
  };

  const syncLabel =
    syncStatus === 'synced' ? 'Synced' : syncStatus === 'catching-up' ? 'Catching up…' : 'Syncing…';

  return (
    <div className={`hang${drawerOpen && !theaterMode ? ' hang-with-chat' : ''}`}>
      {/* Primary cinema player column — single stable media element across tab & theater changes */}
      <section
        className={`watch-stage${theaterMode ? ' watch-stage-theater' : ''}${
          theaterControlsHidden ? ' watch-controls-hidden' : ''
        }`}
        onPointerMove={theaterMode ? bumpTheaterControls : undefined}
        onClick={theaterMode ? bumpTheaterControls : undefined}
        data-testid="watch-together-stage"
      >
        <div className="watch-head">
          <div className="watch-title">
            {screenShareActive && <span className="live-tag">SHARING SCREEN</span>}
            <strong>
              {screenShareActive
                ? isLocalScreenShare
                  ? 'You are sharing your screen'
                  : 'Shared screen'
                : syncState
                  ? syncState.title
                  : 'Watch together'}
            </strong>
            {syncState && !screenShareActive && (
              <span
                className={`watch-sync${syncStatus === 'synced' ? ' watch-sync-ok' : ''}`}
                data-testid="watch-sync-badge"
              >
                {syncLabel}
              </span>
            )}
            {duckActive && autoDuck && (
              <span className="sr-only" data-testid="watch-ducking-badge">
                Video volume lowered while someone speaks
              </span>
            )}
          </div>

          {screenShareActive && isLocalScreenShare && (
            <button type="button" className="btn btn-danger btn-compact" onClick={onToggleScreenShare}>
              <MonitorX aria-hidden="true" />
              Stop sharing
            </button>
          )}
          <IconButton
            icon={theaterMode ? Minimize : Maximize}
            label={theaterMode ? 'Exit theater' : 'Theater'}
            onClick={() => setTheaterMode((v) => !v)}
            data-testid="watch-theater-toggle"
          />
        </div>

        <div className={`watch-viewport${screenShareActive ? ' featured' : ''}`}>
          {screenShareActive ? (
            <>
              {screenShareStream ? (
                <ScreenPlayback stream={screenShareStream} />
              ) : (
                <p className="watch-empty">Connecting shared screen…</p>
              )}
              {screenShareTabAudio && <ScreenPlayback stream={screenShareTabAudio} audio />}
            </>
          ) : !syncState ? (
            <div className="watch-empty" data-testid="watch-empty-state">
              <Tv aria-hidden="true" />
              <strong>Pick something to watch</strong>
              <p>Everyone sees the same moment, in sync.</p>
              <div className="watch-empty-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onSelectTab('source')}
                  data-testid="watch-choose-source-button"
                >
                  <Plus aria-hidden="true" />
                  Add video
                </button>
                {screenShareSupported && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={screenShareBusy || !connected}
                    onClick={onToggleScreenShare}
                    data-testid="watch-empty-screen-share-button"
                  >
                    <MonitorUp aria-hidden="true" />
                    Share screen
                  </button>
                )}
              </div>
            </div>
          ) : syncState.sourceType === 'youtube' ? (
            <iframe
              referrerPolicy="strict-origin-when-cross-origin"
              ref={youtubeIframeRef}
              className="watch-media"
              title={syncState.title}
              src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(
                syncState.sourceId
              )}?enablejsapi=1&rel=0&modestbranding=1`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              data-testid="watch-youtube-iframe"
            />
          ) : (
            <video
              ref={videoRef}
              className="watch-media"
              src={
                syncState.sourceType === 'direct-url'
                  ? syncState.sourceId
                  : (localFileUrl ?? undefined)
              }
              playsInline
              controls={false}
              onLoadedMetadata={() => {
                if (syncState.sourceType === 'local-stream' && localFileUrl) {
                  handleLocalVideoLoaded();
                } else {
                  applySyncToLocalPlayer(syncState, true);
                }
              }}
              onEnded={() => {
                if (canControl && queue.length > 0) handleSkipNext();
              }}
              data-testid="watch-html5-video"
            />
          )}

          {remoteLocalAudioStream && <audio ref={remoteAudioRef} autoPlay playsInline hidden />}

          {autoplayBlocked && syncState && (
            <div className="watch-autoplay-overlay" data-testid="watch-autoplay-overlay">
              <strong>Your browser paused the video</strong>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setAutoplayBlocked(false);
                  applySyncToLocalPlayer(syncState, true);
                }}
                data-testid="watch-autoplay-unlock"
              >
                Tap to watch in sync
              </button>
            </div>
          )}

          <div className="watch-floating-reactions" aria-hidden="true">
            {Object.entries(floatingReactions).map(([key, emoji]) => (
              <span key={key} data-testid="floating">{emoji}</span>
            ))}
          </div>

          {theaterMode && chatOverlayOpen && (
            <aside className="watch-chat-overlay" data-testid="watch-chat-overlay">
              <div className="chat-head">
                <strong>Chat</strong>
                <IconButton icon={X} size="sm" label="Hide chat" onClick={() => setChatOverlayOpen(false)} />
              </div>
              <div className="watch-chat-overlay-log">
                {chatMessages.map((m) => (
                  <div key={`${m.sender}:${m.messageId}`}>
                    <strong>{peers.find((p) => p.peerId === m.sender)?.nickname ?? 'Friend'}: </strong>
                    <span>{m.text}</span>
                  </div>
                ))}
              </div>
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!overlayChatDraft.trim()) return;
                  onSendChat(overlayChatDraft);
                  setOverlayChatDraft('');
                }}
              >
                <input
                  type="text"
                  placeholder="Message"
                  aria-label="Message"
                  value={overlayChatDraft}
                  onChange={(e) => setOverlayChatDraft(e.target.value)}
                />
                <IconButton
                  icon={SendHorizontal}
                  type="submit"
                  tone="primary"
                  label="Send"
                  disabled={!overlayChatDraft.trim()}
                />
              </form>
            </aside>
          )}
        </div>

        <div className="watch-controls">
          {!screenShareActive && (
            <div className="watch-transport">
              <IconButton
                icon={RotateCcw}
                label="Back 10 seconds"
                disabled={!syncState || !canControl}
                onClick={() => handleSeekBy(-10)}
                data-testid="watch-seek-back-button"
              />
              <IconButton
                icon={syncState?.playing ? Pause : Play}
                className="ib-solid"
                label={syncState?.playing ? 'Pause' : 'Play'}
                disabled={!syncState || !canControl}
                onClick={handleTogglePlayPause}
                data-testid="watch-play-pause-button"
              />
              <IconButton
                icon={RotateCw}
                label="Forward 10 seconds"
                disabled={!syncState || !canControl}
                onClick={() => handleSeekBy(10)}
                data-testid="watch-seek-forward-button"
              />
              {syncState && (
                <span className="watch-time" data-testid="watch-time-readout">
                  {formatSec(displayTimeSec)}
                </span>
              )}
            </div>
          )}

          <label className="watch-volume">
            <Volume2 aria-hidden="true" />
            <Slider
              label="Video volume"
              value={videoVolume}
              onChange={setVideoVolume}
              testId="watch-video-volume"
            />
          </label>

          {theaterMode && (
            <>
              <div className="watch-reactions" role="group" aria-label="Reactions">
                {WATCH_REACTIONS.map((emoji) => (
                  <button key={emoji} type="button" className="reaction" onClick={() => onSendReaction(emoji)}>
                    {emoji}
                  </button>
                ))}
              </div>
              <IconButton
                icon={MessageCircle}
                label={chatOverlayOpen ? 'Hide chat' : 'Show chat'}
                tone={chatOverlayOpen ? 'on' : 'plain'}
                onClick={() => setChatOverlayOpen((v) => !v)}
                data-testid="watch-chat-overlay-toggle"
              />
            </>
          )}

          <IconButton
            icon={SlidersHorizontal}
            label="Sound and sync"
            aria-haspopup="dialog"
            aria-expanded={mixerOpen}
            buttonRef={mixerButton}
            onClick={() => setMixerOpen((v) => !v)}
            data-testid="watch-mixer-button"
          />
          {mixerOpen && (
            <Sheet title="Sound and sync" anchor={mixerButton} onClose={() => setMixerOpen(false)}>
              <RowGroup label="Sound">
                <SliderRow
                  icon={Mic}
                  label="Voices"
                  ariaLabel="Friends voice volume"
                  value={voiceMasterVolume}
                  onChange={onVoiceMasterVolumeChange}
                  testId="watch-voice-volume"
                />
                <Row
                  icon={AudioLines}
                  label="Quiet the video when someone talks"
                  on={autoDuck}
                  onClick={() => setAutoDuck((v) => !v)}
                  data-testid="watch-autoduck-toggle"
                />
              </RowGroup>
              <RowGroup label="Sync">
                <Row
                  icon={RefreshCw}
                  label="Sync with everyone now"
                  disabled={!syncState}
                  onClick={() => {
                    if (syncState) applySyncToLocalPlayer(syncState, true);
                    setMixerOpen(false);
                  }}
                  data-testid="watch-resync-button"
                />
                {isHost && (
                  <Row
                    icon={Users}
                    label="Let everyone control playback"
                    on={controllerMode === 'everyone'}
                    onClick={handleControllerModeToggle}
                    data-testid="watch-controller-mode"
                  />
                )}
              </RowGroup>
            </Sheet>
          )}
        </div>
      </section>

      {drawerOpen && !theaterMode && (
        <aside className="chat" aria-label="Hangout panel" data-testid="hangout-social-drawer">
          <div className="panel-head">
            <div className="segments" role="tablist" aria-label="Hangout tabs">
              <button
                type="button"
                role="tab"
                id="hangout-tab-chat"
                aria-selected={activeTab === 'chat'}
                aria-controls="hangout-panel-chat"
                onClick={() => onSelectTab('chat')}
                data-testid="hangout-tab-chat"
              >
                <MessageCircle aria-hidden="true" />
                Chat
              </button>
              <button
                type="button"
                role="tab"
                id="hangout-tab-queue"
                aria-selected={activeTab === 'queue'}
                aria-controls="hangout-panel-queue"
                onClick={() => onSelectTab('queue')}
                data-testid="watch-queue-toggle"
              >
                <ListVideo aria-hidden="true" />
                {queue.length > 0 ? `Up next (${queue.length})` : 'Up next'}
              </button>
              <button
                type="button"
                role="tab"
                id="hangout-tab-source"
                aria-selected={activeTab === 'source'}
                aria-controls="hangout-panel-source"
                onClick={() => onSelectTab('source')}
                data-testid="hangout-tab-source"
              >
                <Link2 aria-hidden="true" />
                Add
              </button>
            </div>
            <IconButton icon={X} size="sm" label="Close panel" onClick={onCloseDrawer} />
          </div>

          {activeTab === 'chat' && (
            <div
              id="hangout-panel-chat"
              role="tabpanel"
              aria-labelledby="hangout-tab-chat"
              className="chat-panel"
            >
              {chatMessages.length === 0 && (
                <p className="chat-empty">No messages yet. Messages disappear when the room ends.</p>
              )}
              <div
                role="log"
                className="chat-log"
                ref={(node) => {
                  if (node) node.scrollTop = node.scrollHeight;
                }}
              >
                {chatMessages.map((m, i) => (
                  <div
                    key={`${m.sender}:${m.messageId}`}
                    className={`bubble${m.sender === me ? ' bubble-me' : ''}`}
                  >
                    {m.sender !== me && chatMessages[i - 1]?.sender !== m.sender && (
                      <strong>
                        {peers.find((p) => p.peerId === m.sender)?.nickname ?? 'Former member'}
                      </strong>
                    )}
                    <span>{m.text}</span>
                  </div>
                ))}
              </div>
              <div className="reaction-row" role="group" aria-label="Reactions">
                {reactions.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className="reaction"
                    disabled={!connected}
                    onClick={() => onSendReaction(r)}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  onSendChat(chatDraft);
                }}
              >
                <input
                  aria-label="Squad message"
                  placeholder="Message"
                  maxLength={500}
                  value={chatDraft}
                  onChange={(e) => onChatDraftChange(e.target.value)}
                />
                <IconButton
                  icon={SendHorizontal}
                  type="submit"
                  tone="primary"
                  label="Send"
                  disabled={!connected || !chatDraft.trim()}
                />
              </form>
            </div>
          )}

          {activeTab === 'queue' && (
            <div
              id="hangout-panel-queue"
              role="tabpanel"
              aria-labelledby="hangout-tab-queue"
              className="chat-panel"
              data-testid="watch-queue-drawer"
            >
              {queue.length === 0 ? (
                <div className="chat-empty">
                  <ListVideo aria-hidden="true" />
                  <p>Nothing queued. Add a link to line up the next video.</p>
                  <button type="button" className="btn btn-secondary" onClick={() => onSelectTab('source')}>
                    <Plus aria-hidden="true" />
                    Add video
                  </button>
                </div>
              ) : (
                <>
                  <ul className="queue-list">
                    {queue.map((item, idx) => (
                      <li key={item.id} data-testid="watch-queue-item">
                        <span className="queue-title">
                          {idx + 1}. <strong>{item.title}</strong>
                        </span>
                        {canControl && (
                          <IconButton
                            icon={Play}
                            size="sm"
                            label={`Play ${item.title}`}
                            onClick={() =>
                              handlePlayQueueItem(
                                item,
                                queue.filter((q) => q.id !== item.id)
                              )
                            }
                          />
                        )}
                        <IconButton
                          icon={Trash2}
                          size="sm"
                          label={`Remove ${item.title}`}
                          onClick={() => emitQueue(queue.filter((q) => q.id !== item.id))}
                        />
                      </li>
                    ))}
                  </ul>
                  {canControl && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleSkipNext}
                      data-testid="watch-skip-next-button"
                    >
                      <SkipForward aria-hidden="true" />
                      Play next
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {activeTab === 'source' && (
            <div
              id="hangout-panel-source"
              role="tabpanel"
              aria-labelledby="hangout-tab-source"
              className="chat-panel"
              data-testid="watch-source-panel"
            >
              <div className="source">
                <label className="field-label" htmlFor="watch-url-input">
                  YouTube or video link
                </label>
                <input
                  id="watch-url-input"
                  type="url"
                  className="text-input"
                  placeholder="https://youtu.be/…"
                  value={sourceInput}
                  onChange={(e) => setSourceInput(e.target.value)}
                  aria-label="Watch Together video URL"
                  data-testid="watch-url-input"
                />
                <input
                  type="text"
                  className="text-input"
                  placeholder="Title (optional)"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  aria-label="Video title"
                />
                <div className="source-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!canControl || !sourceInput.trim()}
                    onClick={handleLoadSource}
                    data-testid="watch-load-button"
                  >
                    <Play aria-hidden="true" />
                    Play now
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={!sourceInput.trim()}
                    onClick={handleAddToQueue}
                    data-testid="watch-queue-add-button"
                  >
                    <ListPlus aria-hidden="true" />
                    Up next
                  </button>
                </div>

                <RowGroup label="Other sources">
                  <label className={`row${canControl ? '' : ' row-disabled'}`}>
                    <Upload aria-hidden="true" />
                    <span className="row-label">Video from this device</span>
                    <input
                      type="file"
                      accept="video/*"
                      hidden
                      disabled={!canControl}
                      onChange={(e) => {
                        handleLocalFilePick(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                      data-testid="watch-local-file-input"
                    />
                  </label>
                  <Row
                    icon={isLocalScreenShare ? MonitorX : MonitorUp}
                    label={isLocalScreenShare ? 'Stop sharing' : 'Share screen'}
                    danger={isLocalScreenShare}
                    disabled={
                      !isLocalScreenShare &&
                      (!screenShareSupported || screenShareActive || screenShareBusy || !connected)
                    }
                    onClick={onToggleScreenShare}
                    data-testid="hangout-screen-share-button"
                  />
                  {screenShareSupported && (
                    <SelectRow
                      icon={Sparkles}
                      label="Screen quality"
                      value={screenHint}
                      disabled={screenShareBusy}
                      options={[
                        { value: 'motion', label: 'Smooth video' },
                        { value: 'detail', label: 'Sharp text' },
                      ]}
                      onChange={onScreenHintChange}
                    />
                  )}
                </RowGroup>

                {!screenShareSupported && (
                  <p className="row-note">
                    Sharing a screen needs a computer. You can still watch one here.
                  </p>
                )}
                {(sourceError || localFileNotice || screenNotice) && (
                  <p role="alert" className="feedback feedback-error">
                    {sourceError || localFileNotice || screenNotice}
                  </p>
                )}
              </div>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
