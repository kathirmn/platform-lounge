import { releaseMedia } from './pilot';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_CORRECTION_SUMMARY,
  INK_PROTOCOL_VERSION,
  MAX_DECK_PAGES,
  StudyDeck,
  pageKey,
  parseBlindPinMessage,
  parseDeckMessage,
  parseInkMessage,
  parsePageKey,
  validateAndStampCompanionStroke,
  type BlindAnswerMessage,
  type BlindPinMessage,
  type BlindPinRoundState,
  type CompanionPointerMessage,
  type CompanionStrokeCommitMessage,
  type CompanionStrokeUndoMessage,
  type DeckMessage,
  type DeckPage,
  type DisplayRotation,
  type InkStroke,
  type LocalBlindPinDraft,
  type PageCorrectionSummary,
  type RemotePointerState,
  type SharedPageMeta,
  type StrokeCommitMessage,
  type StrokeUndoMessage,
} from '@platform-lounge/ink';
import {
  MAX_ROOM_PARTICIPANTS,
  STUDY_TIMER_PROTOCOL_VERSION,
  createIdleTimerState,
  parseStudyControlMessage,
  pauseTimerState,
  resetTimerState,
  shouldAcceptTimerState,
  startTimerState,
  type PeerInfo,
  type ServerSignalingMessage,
  type StudyTimerState,
} from '@platform-lounge/protocol';
import {
  allLocal,
  DeliveryLedger,
  LiveDeskBroadcaster,
  studentNeighbors,
  type RelayNotice,
  type Route,
  StudyPeerConnection,
  type PeerConnectionState,
} from '@platform-lounge/rtc';
import {
  MAX_PAGE_BYTES,
  PageTransferSession,
  isAllowedImageMimeType,
  type AllowedImageMimeType,
  type ReceivedPage,
} from '@platform-lounge/transfer';
import type { ConnectionState, SignalingClient } from '../signaling/client';

const POINTER_TTL_MS = 1800;
const MAX_DEFERRED_MESSAGES = 1000;
const THINKING: LocalBlindPinDraft = { lockedStatus: 'thinking' };

export interface RecipientDeliveryState {
  readonly peerId: string;
  readonly nickname: string;
  readonly status: 'sending' | 'delivered' | 'failed';
  readonly reason?: string;
}

export interface OutboundTransferView {
  readonly key: string;
  readonly pageId: string;
  readonly label: string;
  readonly byteLength: number;
  readonly recipients: Record<string, RecipientDeliveryState>;
}

export interface PageImage {
  readonly fromPeerId: string;
  readonly bytes: Uint8Array;
  readonly mimeType: AllowedImageMimeType;
  readonly objectUrl: string;
  readonly receivedAt: string;
}

/** One approved page as this student sees it. `image` is null until its photo has arrived. */
export interface DeckPageView {
  readonly key: string;
  readonly pageId: string;
  readonly meta: SharedPageMeta;
  readonly fromPeerId: string;
  readonly isOwn: boolean;
  readonly publisherName: string;
  readonly image: PageImage | null;
  readonly strokes: readonly InkStroke[];
  readonly summary: PageCorrectionSummary;
  readonly round: BlindPinRoundState | null;
  readonly localDraft: LocalBlindPinDraft;
}

export interface ActiveSharedPageView {
  readonly meta: SharedPageMeta;
  readonly objectUrl: string;
  readonly bytes: Uint8Array;
  readonly mimeType: AllowedImageMimeType;
}

export interface PublishItem {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly label: string;
  /** Replaces the photo of this published page instead of adding a page. */
  readonly replacesPageId?: string;
}

export type LiveDeskSource = 'phone' | 'camera';

export interface OwnLiveDesk {
  readonly source: LiveDeskSource;
  readonly pausedNames: readonly string[];
  readonly captureHeight: 360 | 720 | 1080;
}

export interface RemoteLiveDesk {
  readonly peerId: string;
  readonly nickname: string;
  readonly rotation: DisplayRotation;
  readonly paused: boolean;
}

export interface UseStudyRoomRtcOptions {
  readonly roomMode?: import('@platform-lounge/protocol').RoomMode;
  readonly companionRoute: Route | null;
  readonly roomCode: string | null;
  readonly activePeerId: string | null;
  readonly isHost: boolean;
  readonly localNickname: string;
  readonly peers: readonly PeerInfo[];
  readonly signalingConnectionState: ConnectionState;
  readonly clientRef: React.MutableRefObject<SignalingClient | null>;
}

type PageMessage = BlindPinMessage | StrokeCommitMessage | StrokeUndoMessage;

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

function makeShortId(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `${prefix}_${hex}`;
}

async function decodeImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      const width = bitmap.width;
      const height = bitmap.height;
      bitmap.close();
      if (width > 0 && height > 0) {
        return { width, height };
      }
    } catch {
      // Fallback to Image element decode.
    }
  }
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') {
      resolve({ width: 1200, height: 800 });
      return;
    }
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 1200;
      const h = img.naturalHeight || 800;
      URL.revokeObjectURL(url);
      resolve({ width: w, height: h });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ width: 1200, height: 800 });
    };
    img.src = url;
  });
}

export function useStudyRoomRtc({
  roomMode = 'study',
  roomCode,
  companionRoute,
  activePeerId,
  isHost,
  localNickname,
  peers,
  signalingConnectionState,
  clientRef,
}: UseStudyRoomRtcOptions) {
  const roomModeRef = useRef(roomMode);
  roomModeRef.current = roomMode;

  // Always join muted with camera off; never call getUserMedia on room entry.
  const [isMuted, setIsMuted] = useState(true);
  const [micGranted, setMicGranted] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [localAudioStream, setLocalAudioStream] = useState<MediaStream | null>(null);
  const [pushToTalkActive, setPushToTalkActive] = useState(false);
  const pushToTalkRef = useRef(false);
  const [audioInputDevices, setAudioInputDevices] = useState<
    readonly { readonly deviceId: string; readonly label: string }[]
  >([]);
  const [selectedMicId, setSelectedMicId] = useState('');

  // Unified opt-in face camera state across Study, Hangout, and Video Call modes.
  const localFaceTrackRef = useRef<MediaStreamTrack | null>(null);
  const [localFaceStream, setLocalFaceStream] = useState<MediaStream | null>(null);
  const [faceCameraActive, setFaceCameraActive] = useState(false);
  const [faceCameraBusy, setFaceCameraBusy] = useState(false);
  const [faceCameraError, setFaceCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const facingModeRef = useRef<'user' | 'environment'>('user');
  const [selfMirrored, setSelfMirrored] = useState(true);
  const [videoInputDevices, setVideoInputDevices] = useState<
    readonly { readonly deviceId: string; readonly label: string }[]
  >([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [remoteFaceStreams, setRemoteFaceStreams] = useState<Record<string, MediaStream>>({});
  const [remoteFaceActive, setRemoteFaceActive] = useState<Record<string, boolean>>({});
  const [remoteMicMuted, setRemoteMicMuted] = useState<Record<string, boolean>>({});

  const [studyTimer, setStudyTimer] = useState<StudyTimerState>(() => createIdleTimerState());
  const studyTimerRef = useRef<StudyTimerState>(studyTimer);
  const [raisedHands, setRaisedHands] = useState<Record<string, boolean>>({});
  const raisedHandsRef = useRef<Record<string, boolean>>({});
  const raiseHandSeqRef = useRef(0);

  const [peerStates, setPeerStates] = useState<Record<string, PeerConnectionState>>({});
  const [channelOpenByPeer, setChannelOpenByPeer] = useState<Record<string, boolean>>({});
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [routes, setRoutes] = useState<Record<string, Route>>({});
  const [relayNotices, setRelayNotices] = useState<Record<string, RelayNotice | null>>({});
  const [votes, setVotes] = useState<Record<string, number>>({});
  // Approved pages, their ink and notes stay in memory while links and sockets come and go.
  const deckRef = useRef(new StudyDeck());
  const imagesRef = useRef(new Map<string, PageImage>());
  const deferredRef = useRef<{ peerId: string; raw: string }[]>([]);
  const [deck, setDeck] = useState<readonly DeckPageView[]>([]);
  const [viewedPageId, setViewedPageId] = useState<string | null>(null);
  const [presenterPageId, setPresenterPageId] = useState<string | null>(null);
  const [remotePointers, setRemotePointers] = useState<readonly RemotePointerState[]>([]);
  const viewedRef = useRef<string | null>(null);
  const viewedIndexRef = useRef(0);
  // New pages open by themselves only until the student picks a page.
  const navigatedRef = useRef(false);
  const autoOpenRef = useRef<string | null>(null);

  const [outboundTransfers, setOutboundTransfers] = useState<readonly OutboundTransferView[]>([]);
  const [transferError, setTransferError] = useState<string | null>(null);
  const ledger = useRef(new DeliveryLedger());
  const queuesRef = useRef(new Map<string, Promise<unknown>>());
  const inFlightRef = useRef(new Map<string, { key: string; transferId: string }>());
  const heldRef = useRef(new Map<string, ReadonlySet<string>>());
  const openTransfersRef = useRef(new Set<string>());
  const earlyAnswers = useRef(new Map<string, BlindAnswerMessage>());

  const [liveDesk, setLiveDesk] = useState<OwnLiveDesk | null>(null);
  const [liveNotice, setLiveNotice] = useState<string | null>(null);
  const [remoteLives, setRemoteLives] = useState<Readonly<Record<string, RemoteLiveDesk>>>({});
  const [liveStreams, setLiveStreams] = useState<Record<string, MediaStream>>({});
  const remoteLivesRef = useRef<Readonly<Record<string, RemoteLiveDesk>>>({});
  const liveRef = useRef<{ source: LiveDeskSource; rotation: DisplayRotation; paused: readonly string[] } | null>(null);
  const broadcasterRef = useRef<LiveDeskBroadcaster | null>(null);

  const peersMapRef = useRef<Map<string, PeerInfo>>(new Map());
  const namesRef = useRef(new Map<string, string>());
  const hostIdRef = useRef<string | null>(null);
  const connectionsRef = useRef<Map<string, StudyPeerConnection>>(new Map());
  const linkStatesRef = useRef(new Map<string, PeerConnectionState>());
  const transfersRef = useRef<Map<string, PageTransferSession>>(new Map());
  const inkChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const pointerChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const activePeerIdRef = useRef<string | null>(activePeerId);
  activePeerIdRef.current = activePeerId;
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const isMutedRef = useRef(true);
  const prevSigStateRef = useRef<ConnectionState>(signalingConnectionState);

  // Each participant knows only their incident edges. Share a short-lived aggregate
  // over reliable WebRTC, never the candidate addresses or accessory identity.
  const friends = peers.filter((p) => p.peerId !== activePeerId);
  const rosterKey = peers.map((p) => p.peerId).sort().join(',');
  const localEdges = allLocal([
    ...friends.map(({ peerId }) => peerStates[peerId] === 'connected' ? routes[peerId] : undefined),
    ...(companionRoute ? [companionRoute] : []),
  ]);
  const roomLocal = localEdges && friends.every(({ peerId }) =>
    (votes[peerId] ?? 0) > performance.now()
  );

  useEffect(() => {
    if (!activePeerId || !rosterKey) return;
    const publish = () => {
      for (const channel of inkChannelsRef.current.values()) {
        if (channel.readyState === 'open') channel.send(localEdges ? 'local:' + rosterKey : 'nonlocal');
      }
      setVotes((prev) => {
        const valid = Object.entries(prev).filter(([, expires]) => expires > performance.now());
        return valid.length === Object.keys(prev).length ? prev : Object.fromEntries(valid);
      });
    };
    publish();
    if (!localEdges) return;
    const id = setInterval(publish, 2000);
    return () => clearInterval(id);
  }, [localEdges, rosterKey, activePeerId]);

  const roomEpoch = roomCode ?? 'room';

  useEffect(() => {
    const nextMap = new Map<string, PeerInfo>();
    for (const peer of peers) {
      nextMap.set(peer.peerId, peer);
      namesRef.current.set(peer.peerId, peer.nickname);
      if (peer.role === 'host') hostIdRef.current = peer.peerId;
    }
    peersMapRef.current = nextMap;
    setVotes({});
  }, [peers]);

  const nameOf = (peerId: string) => namesRef.current.get(peerId) ?? 'Classmate';

  const viewedPage = useCallback(
    (): DeckPage | null => (viewedRef.current ? deckRef.current.get(viewedRef.current) : null),
    []
  );

  /** Copies the deck stores into React state. */
  const refresh = useCallback(() => {
    setDeck(
      deckRef.current.list(hostIdRef.current).map((page) => {
        const key = pageKey(page.meta);
        const image = imagesRef.current.get(key);
        return {
          key,
          pageId: page.meta.pageId,
          meta: page.meta,
          fromPeerId: page.publisherId,
          isOwn: page.publisherId === activePeerIdRef.current,
          publisherName: nameOf(page.publisherId),
          image: image?.fromPeerId === page.publisherId ? image : null,
          strokes: page.ink.getStrokes(),
          summary: page.blind.getSummary(),
          round: page.blind.getRound(),
          localDraft: page.blind.getLocalDraft(),
        };
      })
    );
    setRemotePointers(viewedPage()?.ink.getRemotePointers() ?? []);
  }, [viewedPage]);

  // Prune expired remote pointers while any are visible.
  useEffect(() => {
    if (remotePointers.length === 0) {
      return;
    }
    const id = setInterval(() => {
      const ink = viewedPage()?.ink;
      if (ink?.pruneExpiredPointers(Date.now(), POINTER_TTL_MS)) {
        setRemotePointers(ink.getRemotePointers());
      }
    }, 400);
    return () => clearInterval(id);
  }, [remotePointers.length, viewedPage]);

  const sendInk = useCallback((peerId: string, payload: object) => {
    const channel = inkChannelsRef.current.get(peerId);
    if (channel?.readyState !== 'open') return;
    try {
      channel.send(JSON.stringify({ v: INK_PROTOCOL_VERSION, ...payload }));
    } catch {
      // The channel is closing. Its pages and ink are synced again when a link reopens.
    }
  }, []);

  const broadcastOnInkChannels = useCallback(
    (payload: object) => {
      for (const peerId of inkChannelsRef.current.keys()) sendInk(peerId, payload);
    },
    [sendInk]
  );

  const broadcastOnPointerChannels = useCallback((payload: object) => {
    const raw = JSON.stringify({ v: INK_PROTOCOL_VERSION, ...payload });
    for (const channel of pointerChannelsRef.current.values()) {
      if (channel.readyState === 'open') {
        try {
          channel.send(raw);
        } catch {
          // Unreliable ephemeral channel: safe to drop.
        }
      }
    }
  }, []);

  // --- Live desk -----------------------------------------------------------------------------

  /** Detaches the camera from every classmate first, then tells them. Safe to call twice. */
  const stopLiveDesk = useCallback(
    (notice: string | null = null) => {
      const live = liveRef.current;
      if (!live) return;
      liveRef.current = null;
      broadcasterRef.current?.stop();
      broadcastOnInkChannels({
        type: 'live-desk',
        roomEpoch,
        active: false,
        paused: false,
        rotation: live.rotation,
      });
      setLiveDesk(null);
      setLiveNotice(notice);
    },
    [broadcastOnInkChannels, roomEpoch]
  );
  const stopLiveDeskRef = useRef(stopLiveDesk);
  stopLiveDeskRef.current = stopLiveDesk;

  const sendLiveState = useCallback(
    (peerId: string) => {
      const live = liveRef.current;
      if (!live) return;
      sendInk(peerId, {
        type: 'live-desk',
        roomEpoch,
        active: true,
        paused: live.paused.includes(peerId),
        rotation: live.rotation,
      });
    },
    [roomEpoch, sendInk]
  );

  /** Returns an error message when the live desk cannot start. */
  const startLiveDesk = useCallback(
    (source: LiveDeskSource, track: MediaStreamTrack, rotation: DisplayRotation): string | null => {
      const other = Object.values(remoteLivesRef.current)[0];
      if (other) return `${other.nickname} is already sharing a live desk. Only one can be live.`;
      const broadcaster = new LiveDeskBroadcaster((status) => {
        const live = liveRef.current;
        if (!live || broadcasterRef.current !== broadcaster) return;
        if (status.allPaused) {
          stopLiveDeskRef.current(
            'Live desk stopped because the connection or this device could not keep up. Voice was kept first. Share a still page instead.'
          );
          return;
        }
        const changed = status.pausedPeerIds.filter((id) => !live.paused.includes(id));
        live.paused = status.pausedPeerIds;
        changed.forEach(sendLiveState);
        setLiveDesk({
          source: live.source,
          pausedNames: status.pausedPeerIds.map(nameOf),
          captureHeight: status.captureHeight,
        });
      });
      stopLiveDeskRef.current();
      // Classmates get a copy of the phone's track, so ending theirs keeps the private preview.
      broadcaster.start(source === 'phone' ? track.clone() : track);
      broadcasterRef.current = broadcaster;
      liveRef.current = { source, rotation, paused: [] };
      track.addEventListener(
        'ended',
        () => {
          if (broadcasterRef.current === broadcaster) {
            stopLiveDeskRef.current('Live desk stopped because the camera closed.');
          }
        },
        { once: true }
      );
      for (const [peerId, channel] of inkChannelsRef.current) {
        const link = connectionsRef.current.get(peerId);
        if (link && channel.readyState === 'open') broadcaster.addLink(peerId, link);
        sendLiveState(peerId);
      }
      setLiveNotice(null);
      setLiveDesk({ source, pausedNames: [], captureHeight: 720 });
      return null;
    },
    [sendLiveState]
  );

  const setLiveDeskRotation = useCallback(
    (rotation: DisplayRotation) => {
      if (!liveRef.current || liveRef.current.rotation === rotation) return;
      liveRef.current.rotation = rotation;
      for (const peerId of inkChannelsRef.current.keys()) sendLiveState(peerId);
    },
    [sendLiveState]
  );

  const updateRemoteLives = useCallback((next: Readonly<Record<string, RemoteLiveDesk>>) => {
    remoteLivesRef.current = next;
    setRemoteLives(next);
  }, []);

  // --- Deck and page delivery ----------------------------------------------------------------

  const sendFocus = useCallback(
    (peerIds: Iterable<string>) => {
      if (!isHostRef.current) return;
      const openRounds = deckRef.current
        .list()
        .map((page) => page.blind.getRound())
        .filter((round) => round?.phase === 'collecting')
        .map((round) => round!.roundId);
      for (const peerId of peerIds) {
        sendInk(peerId, { type: 'deck-focus', roomEpoch, pageId: viewedRef.current, openRounds });
      }
    },
    [roomEpoch, sendInk]
  );

  const showPage = useCallback(
    (pageId: string | null) => {
      viewedRef.current = pageId;
      viewedIndexRef.current = Math.max(
        0,
        deckRef.current.list(hostIdRef.current).findIndex((p) => p.meta.pageId === pageId)
      );
      setViewedPageId(pageId);
      sendFocus(inkChannelsRef.current.keys());
      refresh();
    },
    [refresh, sendFocus]
  );

  const selectPage = useCallback(
    (pageId: string) => {
      if (!deckRef.current.get(pageId)) return;
      navigatedRef.current = true;
      showPage(pageId);
    },
    [showPage]
  );

  const sendDeckState = useCallback(
    (peerIds: Iterable<string>, sync: boolean) => {
      const me = activePeerIdRef.current;
      if (!me) return;
      const pages = deckRef.current.ownPages(me).map((page) => page.meta);
      for (const peerId of peerIds) sendInk(peerId, { type: 'deck-state', roomEpoch, sync, pages });
    },
    [roomEpoch, sendInk]
  );

  const setRecipient = useCallback(
    (key: string, peerId: string, status: RecipientDeliveryState['status'], reason?: string) => {
      setOutboundTransfers((prev) =>
        prev.map((item) =>
          item.key === key
            ? {
                ...item,
                recipients: {
                  ...item.recipients,
                  [peerId]: { peerId, nickname: nameOf(peerId), status, reason },
                },
              }
            : item
        )
      );
    },
    []
  );

  const isCurrentKey = useCallback((key: string) => {
    const parsed = parsePageKey(key);
    const page = parsed && deckRef.current.get(parsed.pageId);
    return Boolean(page && page.meta.pageRevision === parsed.pageRevision);
  }, []);

  const attemptTransfer = useCallback(
    async (key: string, peerId: string) => {
      const image = imagesRef.current.get(key);
      // A retake or removal while this page waited in the queue.
      if (!image || !isCurrentKey(key)) return false;
      const session = transfersRef.current.get(peerId);
      if (!session) {
        setRecipient(key, peerId, 'failed', 'channel_not_open');
        return false;
      }
      const transferId = makeShortId('tx');
      inFlightRef.current.set(peerId, { key, transferId });
      const result = await session
        .sendPage({ transferId, pageId: key, mimeType: image.mimeType, bytes: image.bytes })
        .catch(() => ({ status: 'failed' as const, reason: 'send_failed' }));
      if (inFlightRef.current.get(peerId)?.transferId === transferId) {
        inFlightRef.current.delete(peerId);
      }
      setRecipient(key, peerId, result.status, result.reason);
      return result.status === 'delivered';
    },
    [isCurrentKey, setRecipient]
  );

  /** One page at a time per classmate, so early pages finish first on a slow link. */
  const sendToRecipient = useCallback(
    (key: string, peerId: string) =>
      ledger.current.deliver(key, peerId, () => {
        setRecipient(key, peerId, 'sending');
        const previous = queuesRef.current.get(peerId) ?? Promise.resolve();
        const run = previous.then(() => attemptTransfer(key, peerId));
        queuesRef.current.set(peerId, run.catch(() => undefined));
        return run;
      }),
    [attemptTransfer, setRecipient]
  );

  /** Sends one classmate only the pages they reported missing, once their channel is open. */
  const recoverMissing = useCallback(
    (peerId: string) => {
      const held = heldRef.current.get(peerId);
      const me = activePeerIdRef.current;
      if (!held || !me || !openTransfersRef.current.has(peerId)) return;
      heldRef.current.delete(peerId);
      for (const page of deckRef.current.ownPages(me)) {
        const key = pageKey(page.meta);
        ledger.current.reconcile(key, peerId, held.has(key));
        if (held.has(key)) setRecipient(key, peerId, 'delivered');
        else void sendToRecipient(key, peerId);
      }
    },
    [sendToRecipient, setRecipient]
  );

  const sendHave = useCallback(
    (publisherId: string) => {
      const keys = deckRef.current
        .ownPages(publisherId)
        .map((page) => pageKey(page.meta))
        .filter((key) => imagesRef.current.get(key)?.fromPeerId === publisherId);
      sendInk(publisherId, { type: 'deck-have', roomEpoch, keys });
    },
    [roomEpoch, sendInk]
  );

  const requestMissingPage = useCallback(
    (pageId: string) => {
      const page = deckRef.current.get(pageId);
      if (page) sendHave(page.publisherId);
    },
    [sendHave]
  );

  const openNewPage = useCallback(() => {
    const pageId = autoOpenRef.current;
    const page = pageId ? deckRef.current.get(pageId) : null;
    if (!page || !imagesRef.current.has(pageKey(page.meta))) return;
    autoOpenRef.current = null;
    if (!navigatedRef.current) showPage(pageId);
  }, [showPage]);

  const replayRef = useRef<(peerId: string, raw: string) => void>(() => undefined);

  /** Drops photos and transfers of replaced or removed pages and keeps a valid page open. */
  const settleDeck = useCallback(
    (removed: readonly string[] = []) => {
      const orphans: string[] = [];
      for (const [key, image] of imagesRef.current) {
        const parsed = parsePageKey(key)!;
        const page = deckRef.current.get(parsed.pageId);
        if (!page && !removed.includes(parsed.pageId)) orphans.push(key);
        else if (!page || page.meta.pageRevision > parsed.pageRevision) {
          imagesRef.current.delete(key);
          URL.revokeObjectURL(image.objectUrl);
        }
      }
      for (const key of orphans.slice(0, -MAX_DECK_PAGES)) {
        URL.revokeObjectURL(imagesRef.current.get(key)!.objectUrl);
        imagesRef.current.delete(key);
      }
      for (const [peerId, { key, transferId }] of inFlightRef.current) {
        if (!isCurrentKey(key)) transfersRef.current.get(peerId)?.abortTransfer(transferId, 'superseded');
      }
      setOutboundTransfers((prev) => prev.filter((item) => isCurrentKey(item.key)));

      const deferred = deferredRef.current;
      deferredRef.current = [];
      for (const { peerId, raw } of deferred) replayRef.current(peerId, raw);

      if (!viewedPage()) {
        const list = deckRef.current.list(hostIdRef.current);
        showPage(list[Math.min(viewedIndexRef.current, list.length - 1)]?.meta.pageId ?? null);
      }
      refresh();
    },
    [isCurrentKey, refresh, showPage, viewedPage]
  );

  const handleDeckMessage = useCallback(
    (remotePeerId: string, msg: Exclude<DeckMessage, { type: 'stroke-sync' }>) => {
      if (msg.type === 'deck-state') {
        const change = deckRef.current.applyState(remotePeerId, msg.pages);
        if (change.added[0]) autoOpenRef.current = change.added[0];
        settleDeck(change.removed);
        openNewPage();
        if (msg.sync) sendHave(remotePeerId);
      } else if (msg.type === 'deck-have') {
        heldRef.current.set(remotePeerId, new Set(msg.keys));
        recoverMissing(remotePeerId);
      } else if (msg.type === 'deck-focus') {
        if (peersMapRef.current.get(remotePeerId)?.role !== 'host') return;
        setPresenterPageId(msg.pageId);
        for (const page of deckRef.current.list()) page.blind.dropClosedRound(msg.openRounds);
        refresh();
      } else {
        if (!msg.active) {
          updateRemoteLives(without(remoteLivesRef.current, remotePeerId));
          return;
        }
        // One featured stream: if two students start together, everyone keeps the same one.
        if (liveRef.current && remotePeerId < activePeerIdRef.current!) {
          stopLiveDeskRef.current(`${nameOf(remotePeerId)} started a live desk at the same time, so yours stopped.`);
        }
        updateRemoteLives({
          ...remoteLivesRef.current,
          [remotePeerId]: {
            peerId: remotePeerId,
            nickname: nameOf(remotePeerId),
            rotation: msg.rotation,
            paused: msg.paused,
          },
        });
      }
    },
    [openNewPage, recoverMissing, refresh, sendHave, settleDeck, updateRemoteLives]
  );

  const handleBlindMessage = useCallback(
    (page: DeckPage, remotePeerId: string, msg: BlindPinMessage) => {
      const { blind } = page;
      switch (msg.type) {
        case 'blind-round-start':
          if (peersMapRef.current.get(remotePeerId)?.role === 'host') {
            blind.applyRoundStart(msg, remotePeerId);
          }
          break;
        case 'blind-status':
          blind.applyPeerStatus(msg, remotePeerId);
          break;
        case 'blind-reveal':
          if (blind.applyReveal(msg, remotePeerId)) {
            // Answers on another edge may beat the host's reveal. Never display them early.
            for (const [id, answer] of earlyAnswers.current) {
              if (answer.roundId !== msg.roundId) continue;
              blind.applyRevealedAnswer(answer, answer.peerId);
              earlyAnswers.current.delete(id);
            }
            const answer = blind.buildLocalAnswerMessage(activePeerIdRef.current ?? '');
            if (answer) broadcastOnInkChannels(answer);
          }
          break;
        case 'blind-answer': {
          const round = blind.getRound();
          if (round?.phase === 'collecting' && round.roundId === msg.roundId && msg.peerId === remotePeerId) {
            earlyAnswers.current.set(`${msg.roundId}:${remotePeerId}`, msg);
            return;
          }
          blind.applyRevealedAnswer(msg, remotePeerId);
          break;
        }
        case 'blind-round-end':
          blind.applyRoundEnd(msg, remotePeerId);
          break;
        case 'blind-summary-update':
          blind.applySummaryUpdate(msg);
      }
      refresh();
    },
    [broadcastOnInkChannels, refresh]
  );

  const handleInkMessage = useCallback(
    (remotePeerId: string, raw: string) => {
      const deckMsg = parseDeckMessage(raw);
      if (deckMsg && deckMsg.roomEpoch !== roomEpoch) return;
      if (deckMsg && deckMsg.type !== 'stroke-sync') {
        handleDeckMessage(remotePeerId, deckMsg);
        return;
      }
      const inkMsg = deckMsg ? null : (parseBlindPinMessage(raw) ?? parseInkMessage(raw));
      const msg = deckMsg ?? inkMsg;
      if (!msg || msg.type === 'pointer-move' || msg.type === 'pointer-clear') return;

      const page = deckRef.current.get(msg.pageId);
      if (!page || page.meta.pageRevision < msg.pageRevision) {
        // A classmate's ink can beat the publisher's page list. Apply it once the page is known.
        deferredRef.current.push({ peerId: remotePeerId, raw });
        if (deferredRef.current.length > MAX_DEFERRED_MESSAGES) deferredRef.current.shift();
        return;
      }
      if (msg.type === 'stroke-sync') {
        if (page.meta.pageRevision === msg.pageRevision) {
          page.ink.retainAuthorStrokes(remotePeerId, msg.strokeIds);
          refresh();
        }
        return;
      }
      const pageMsg: PageMessage = msg;
      if (pageMsg.type !== 'stroke-commit' && pageMsg.type !== 'stroke-undo') {
        handleBlindMessage(page, remotePeerId, pageMsg);
        return;
      }
      if (page.blind.isPublicInkLocked()) return;
      // Stamp remotePeerId so a peer cannot spoof another student's authorPeerId.
      const applied =
        pageMsg.type === 'stroke-commit'
          ? page.ink.applyStrokeCommit({
              ...pageMsg,
              stroke: { ...pageMsg.stroke, authorPeerId: remotePeerId },
            })
          : page.ink.applyStrokeUndo({ ...pageMsg, authorPeerId: remotePeerId });
      if (applied) refresh();
    },
    [handleBlindMessage, handleDeckMessage, refresh, roomEpoch]
  );
  replayRef.current = handleInkMessage;

  /**
   * Runs when a link opens or recovers. Sends this student's page list, strokes and notes.
   * The other end answers with the photos it holds, so only missing ones are sent again.
   */
  const syncPeer = useCallback(
    (peerId: string) => {
      const me = activePeerIdRef.current;
      if (!me || inkChannelsRef.current.get(peerId)?.readyState !== 'open') return;
      sendDeckState([peerId], true);
      sendFocus([peerId]);
      for (const page of deckRef.current.list(hostIdRef.current)) {
        const { roomEpoch: epoch, pageId, pageRevision } = page.meta;
        const envelope = { roomEpoch: epoch, pageId, pageRevision };
        const own = page.ink.getStrokes().filter((stroke) => stroke.authorPeerId === me);
        for (const stroke of own) sendInk(peerId, { type: 'stroke-commit', ...envelope, stroke });
        sendInk(peerId, { type: 'stroke-sync', ...envelope, strokeIds: own.map((s) => s.strokeId) });
        if (page.blind.hasNotes()) {
          sendInk(peerId, {
            type: 'blind-summary-update',
            ...envelope,
            summary: page.blind.getSummary(),
            sync: true,
          });
        }
      }
      const link = connectionsRef.current.get(peerId);
      if (liveRef.current && link) {
        broadcasterRef.current?.addLink(peerId, link);
        sendLiveState(peerId);
      }
      // Sync current P2P study timer (from host) and local raised hand state to newly connected peer.
      const ch = inkChannelsRef.current.get(peerId);
      if (ch && ch.readyState === 'open') {
        if (isHostRef.current && studyTimerRef.current.seq > 0) {
          ch.send(
            JSON.stringify({
              v: STUDY_TIMER_PROTOCOL_VERSION,
              type: 'study-timer',
              state: studyTimerRef.current,
            })
          );
        }
        if (raisedHandsRef.current[me]) {
          ch.send(
            JSON.stringify({
              v: STUDY_TIMER_PROTOCOL_VERSION,
              type: 'raise-hand',
              raised: true,
              seq: raiseHandSeqRef.current,
            })
          );
        }
      }
    },
    [sendDeckState, sendFocus, sendInk, sendLiveState]
  );

  const attachInkChannel = useCallback(
    (remotePeerId: string, channel: RTCDataChannel) => {
      inkChannelsRef.current.set(remotePeerId, channel);
      const onMessage = (event: MessageEvent<unknown>) => {
        if (typeof event.data !== 'string' || inkChannelsRef.current.get(remotePeerId) !== channel) {
          return;
        }
        if (event.data === 'nonlocal' || event.data.startsWith('local:')) {
          const matches = event.data === 'local:' + [...peersMapRef.current.keys()].sort().join(',');
          setVotes((prev) => ({ ...prev, [remotePeerId]: matches ? performance.now() + 5000 : 0 }));
          return;
        }
        const control = parseStudyControlMessage(event.data);
        if (control) {
          if (control.type === 'study-timer') {
            if (
              remotePeerId === hostIdRef.current &&
              shouldAcceptTimerState(studyTimerRef.current, control.state)
            ) {
              studyTimerRef.current = control.state;
              setStudyTimer(control.state);
            }
          } else if (control.type === 'raise-hand') {
            const next = { ...raisedHandsRef.current, [remotePeerId]: control.raised };
            if (!control.raised) delete next[remotePeerId];
            raisedHandsRef.current = next;
            setRaisedHands(next);
          }
          return;
        }
        handleInkMessage(remotePeerId, event.data);
      };
      channel.addEventListener('open', () => syncPeer(remotePeerId));
      channel.addEventListener('message', onMessage);
      syncPeer(remotePeerId);
    },
    [handleInkMessage, syncPeer]
  );

  const attachPointerChannel = useCallback((remotePeerId: string, channel: RTCDataChannel) => {
    pointerChannelsRef.current.set(remotePeerId, channel);
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      const msg = typeof event.data === 'string' ? parseInkMessage(event.data) : null;
      if (msg?.type !== 'pointer-move' && msg?.type !== 'pointer-clear') return;
      const ink = deckRef.current.get(msg.pageId)?.ink;
      const changed =
        msg.type === 'pointer-move'
          ? ink?.applyPointerMove({
              ...msg,
              peerId: remotePeerId,
              nickname: peersMapRef.current.get(remotePeerId)?.nickname ?? msg.nickname,
            })
          : ink?.applyPointerClear({ ...msg, peerId: remotePeerId });
      if (changed && msg.pageId === viewedRef.current) setRemotePointers(ink!.getRemotePointers());
    });
  }, []);

  const attachTransferSession = useCallback(
    (remotePeerId: string, channel: RTCDataChannel) => {
      transfersRef.current.get(remotePeerId)?.destroy();

      const session = new PageTransferSession({
        channel,
        onPageReceived: (page: ReceivedPage) => {
          const parsed = parsePageKey(page.pageId);
          const known = parsed && deckRef.current.get(parsed.pageId);
          if (
            !parsed ||
            imagesRef.current.has(page.pageId) ||
            (known && (known.publisherId !== remotePeerId || known.meta.pageRevision > parsed.pageRevision))
          ) {
            return;
          }
          const copy = new Uint8Array(page.bytes);
          imagesRef.current.set(page.pageId, {
            fromPeerId: remotePeerId,
            bytes: copy,
            mimeType: page.mimeType,
            objectUrl: URL.createObjectURL(new Blob([copy.buffer], { type: page.mimeType })),
            receivedAt: new Date().toLocaleTimeString(),
          });
          setTransferError(null);
          openNewPage();
          refresh();
        },
        onReceiveError: (_transferId, reason) => {
          if (reason !== 'superseded') {
            setTransferError(`Incoming page rejected (${reason}). Sender can retry.`);
          }
        },
      });

      const syncOpen = () => {
        if (transfersRef.current.get(remotePeerId) !== session) return;
        const open = channel.readyState === 'open';
        if (open) openTransfersRef.current.add(remotePeerId);
        else openTransfersRef.current.delete(remotePeerId);
        setChannelOpenByPeer((prev) => ({ ...prev, [remotePeerId]: open }));
        recoverMissing(remotePeerId);
      };
      transfersRef.current.set(remotePeerId, session);
      channel.addEventListener('open', syncOpen);
      channel.addEventListener('close', syncOpen);
      syncOpen();
    },
    [openNewPage, recoverMissing, refresh]
  );

  const ensurePeerConnection = useCallback(
    (remotePeerId: string): StudyPeerConnection | null => {
      if (!activePeerId || remotePeerId === activePeerId) {
        return null;
      }
      const existing = connectionsRef.current.get(remotePeerId);
      if (existing) {
        return existing;
      }

      if (connectionsRef.current.size >= MAX_ROOM_PARTICIPANTS - 1) return null;
      const pc = new StudyPeerConnection({
        localPeerId: activePeerId,
        remotePeerId,
        initialMuted: isMutedRef.current,
        callbacks: {
          onSample: (sample) => {
            const { route } = sample;
            setRoutes((prev) => prev[remotePeerId] === route ? prev : { ...prev, [remotePeerId]: route });
            broadcasterRef.current?.sample(remotePeerId, sample);
          },
          onTurnRequest: (to, reason) => {
            clientRef.current?.sendTurnRequest(to, reason);
          },
          onRelayNotice: (peerId, notice) => {
            setRelayNotices((prev) => ({ ...prev, [peerId]: notice }));
          },
          onSignalOffer: (to, sdp) => {
            clientRef.current?.sendOffer(to, sdp);
          },
          onSignalAnswer: (to, sdp) => {
            clientRef.current?.sendAnswer(to, sdp);
          },
          onSignalIce: (to, candidate) => {
            clientRef.current?.sendIce(to, candidate);
          },
          onStateChange: (peerId, nextState) => {
            const previous = linkStatesRef.current.get(peerId);
            linkStatesRef.current.set(peerId, nextState);
            setPeerStates((prev) => ({ ...prev, [peerId]: nextState }));
            // Channels survive a short network change, so ask again for anything missed.
            if (nextState === 'connected' && (previous === 'reconnecting' || previous === 'failed')) {
              syncPeer(peerId);
            }
          },
          onRemoteAudioStream: (peerId, stream) => {
            setRemoteStreams((prev) => ({ ...prev, [peerId]: stream }));
          },
          onRemoteLiveDesk: (peerId, stream) => {
            setLiveStreams((prev) => ({ ...prev, [peerId]: stream }));
          },
          onDataChannel: (peerId, channel) => {
            attachTransferSession(peerId, channel);
          },
          onInkChannel: (peerId, channel) => {
            attachInkChannel(peerId, channel);
          },
          onPointerChannel: (peerId, channel) => {
            attachPointerChannel(peerId, channel);
          },
        },
      });

      connectionsRef.current.set(remotePeerId, pc);
      setPeerStates((prev) => ({ ...prev, [remotePeerId]: pc.getState() }));

      pc.hangout.setQualityProfile(roomModeRef.current === 'call' ? 'call' : 'standard');
      pc.hangout.onChange = () => {
        const faceStream = pc.hangout.stream('face');
        setRemoteFaceStreams((prev) => {
          if (faceStream) {
            return prev[remotePeerId] === faceStream ? prev : { ...prev, [remotePeerId]: faceStream };
          }
          return prev[remotePeerId] ? without(prev, remotePeerId) : prev;
        });
        setRemoteFaceActive((prev) =>
          prev[remotePeerId] === pc.hangout.remote.face
            ? prev
            : { ...prev, [remotePeerId]: pc.hangout.remote.face }
        );
        setRemoteMicMuted((prev) =>
          prev[remotePeerId] === pc.hangout.remote.muted
            ? prev
            : { ...prev, [remotePeerId]: pc.hangout.remote.muted }
        );
      };

      if (localAudioTrackRef.current) {
        void pc.setLocalAudioTrack(localAudioTrackRef.current);
      }
      if (roomModeRef.current !== 'study' || localFaceTrackRef.current) {
        pc.enableHangout();
      }
      pc.hangout.setFace(localFaceTrackRef.current, isMutedRef.current && !pushToTalkRef.current);

      return pc;
    },
    [activePeerId, attachInkChannel, attachPointerChannel, attachTransferSession, clientRef, syncPeer]
  );

  const closePeer = useCallback(
    (peerId: string) => {
      transfersRef.current.get(peerId)?.destroy();
      transfersRef.current.delete(peerId);
      openTransfersRef.current.delete(peerId);
      heldRef.current.delete(peerId);
      inFlightRef.current.delete(peerId);
      inkChannelsRef.current.delete(peerId);
      pointerChannelsRef.current.delete(peerId);
      broadcasterRef.current?.removeLink(peerId);
      connectionsRef.current.get(peerId)?.close();
      connectionsRef.current.delete(peerId);
      linkStatesRef.current.delete(peerId);
      updateRemoteLives(without(remoteLivesRef.current, peerId));
      setLiveStreams((prev) => without(prev, peerId));
      setRemoteFaceStreams((prev) => without(prev, peerId));
      setRemoteFaceActive((prev) => without(prev, peerId));
      setRemoteMicMuted((prev) => without(prev, peerId));
      setRoutes((prev) => without(prev, peerId));
      setRelayNotices((prev) => without(prev, peerId));
      setPeerStates((prev) => without(prev, peerId));
      setChannelOpenByPeer((prev) => without(prev, peerId));
      setRemoteStreams((prev) => without(prev, peerId));
    },
    [updateRemoteLives]
  );

  const releaseSession = useCallback(() => {
    activePeerIdRef.current = null;
    stopLiveDeskRef.current();
    if (localFaceTrackRef.current) {
      localFaceTrackRef.current.onended = null;
      localFaceTrackRef.current.stop();
      localFaceTrackRef.current = null;
    }
    for (const peerId of [...connectionsRef.current.keys()]) closePeer(peerId);
    releaseMedia(localAudioTrackRef.current, imagesRef.current);
    localAudioTrackRef.current = null;
    deckRef.current.clear();
    deferredRef.current = [];
    queuesRef.current.clear();
    earlyAnswers.current.clear();
    namesRef.current.clear();
    ledger.current = new DeliveryLedger();
    hostIdRef.current = null;
    viewedRef.current = null;
    viewedIndexRef.current = 0;
    navigatedRef.current = false;
    autoOpenRef.current = null;
  }, [closePeer]);

  useEffect(() => () => releaseSession(), [releaseSession]);

  // Update video quality profile across all peer links whenever roomMode switches.
  useEffect(() => {
    const profile = roomMode === 'call' ? 'call' : 'standard';
    for (const pc of connectionsRef.current.values()) {
      pc.hangout.setQualityProfile(profile);
    }
  }, [roomMode]);

  // Reconcile only the affected edges of the four-student mesh.
  useEffect(() => {
    if (!activePeerId) {
      releaseSession();
      isMutedRef.current = true;
      pushToTalkRef.current = false;
      setPushToTalkActive(false);
      setIsMuted(true);
      setMicGranted(false);
      setMicError(null);
      setLocalAudioStream(null);
      setAudioInputDevices([]);
      setSelectedMicId('');
      setLocalFaceStream(null);
      setFaceCameraActive(false);
      setFaceCameraBusy(false);
      setFaceCameraError(null);
      facingModeRef.current = 'user';
      setFacingMode('user');
      setSelfMirrored(true);
      setVideoInputDevices([]);
      setSelectedCameraId('');
      setRemoteFaceStreams({});
      setRemoteFaceActive({});
      setRemoteMicMuted({});
      const idleTimer = createIdleTimerState();
      studyTimerRef.current = idleTimer;
      setStudyTimer(idleTimer);
      raisedHandsRef.current = {};
      setRaisedHands({});
      raiseHandSeqRef.current = 0;
      setOutboundTransfers([]);
      setTransferError(null);
      setDeck([]);
      setViewedPageId(null);
      setPresenterPageId(null);
      setRemotePointers([]);
      setLiveNotice(null);
      return;
    }

    const remoteIds = studentNeighbors(activePeerId, peers.map((p) => p.peerId));

    // Close connections for peers who left the room. Their approved pages stay available.
    for (const peerId of [...connectionsRef.current.keys()]) {
      if (remoteIds.has(peerId)) continue;
      for (const page of deckRef.current.list()) page.blind.markPeerDisconnected(peerId);
      if (raisedHandsRef.current[peerId]) {
        const nextHands = { ...raisedHandsRef.current };
        delete nextHands[peerId];
        raisedHandsRef.current = nextHands;
        setRaisedHands(nextHands);
      }
      closePeer(peerId);
      refresh();
    }

    // Create connections for remote peers currently in the room.
    for (const remoteId of remoteIds) {
      ensurePeerConnection(remoteId);
    }
  }, [activePeerId, peers, closePeer, ensurePeerConnection, refresh, releaseSession]);

  // Preserve mute state across WebSocket signaling reconnects — never auto-unmute.
  useEffect(() => {
    const prev = prevSigStateRef.current;
    prevSigStateRef.current = signalingConnectionState;
    if (signalingConnectionState === 'reconnecting') {
      // A camera never comes back by itself. The student starts it again.
      stopLiveDeskRef.current('Live desk stopped because the room connection dropped. Start it again when you are ready.');
    }
    if (prev === 'reconnecting' && signalingConnectionState === 'connected') {
      if (localAudioTrackRef.current) {
        localAudioTrackRef.current.enabled = !isMutedRef.current;
      }
      for (const pc of connectionsRef.current.values()) {
        pc.setMuted(isMutedRef.current);
      }
    }
  }, [signalingConnectionState]);

  const handleIncomingSignal = useCallback(
    (msg: Extract<ServerSignalingMessage, { type: 'offer' | 'answer' | 'ice' }>) => {
      const pc = ensurePeerConnection(msg.from);
      if (!pc) {
        return;
      }
      if (msg.type === 'offer') {
        void pc.handleRemoteOffer(msg.sdp);
      } else if (msg.type === 'answer') {
        void pc.handleRemoteAnswer(msg.sdp);
      } else if (msg.type === 'ice') {
        void pc.handleRemoteIce(msg.candidate);
      }
    },
    [ensurePeerConnection]
  );

  // Relay answers name one peer. Every other connection stays exactly as it is.
  const handleTurnMessage = useCallback(
    (msg: Extract<ServerSignalingMessage, { type: 'turn-credentials' | 'turn-denied' }>) => {
      const pc = connectionsRef.current.get(msg.targetPeerId);
      if (msg.type === 'turn-credentials') {
        pc?.applyTurnCredentials(msg);
      } else {
        pc?.denyTurn(msg.message);
      }
    },
    []
  );

  const retryDirect = useCallback((peerId: string) => {
    connectionsRef.current.get(peerId)?.retryDirect();
  }, []);

  /**
   * Explicitly requests microphone ONLY on user click, preferring mono Opus 24–40 kbps
   * with echoCancellation, noiseSuppression, and autoGainControl.
   * Falls back to `{ audio: true, video: false }` if a mobile browser rejects specific constraints.
   */
  // Tell friends when this mic changes; without this they only hear about it on a camera change.
  useEffect(() => {
    for (const pc of connectionsRef.current.values()) {
      pc.hangout.setFace(localFaceTrackRef.current, isMuted && !pushToTalkActive);
    }
  }, [isMuted, pushToTalkActive]);

  const toggleMic = useCallback(async () => {
    setMicError(null);

    if (!localAudioTrackRef.current) {
      const requestingPeer = activePeerIdRef.current;
      if (!window.isSecureContext) {
        setMicError(
          'Microphone access requires an HTTPS connection. Open this room via its https:// link.'
        );
        return;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setMicError(
          'Microphone capture is unavailable in this browser. Copy the invite link and open it in Chrome or Safari.'
        );
        return;
      }
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: { ideal: 1 },
            },
            video: false,
          });
        } catch (constraintErr) {
          const errName = constraintErr instanceof Error ? constraintErr.name : '';
          if (errName === 'OverconstrainedError' || errName === 'TypeError') {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: false,
            });
          } else {
            throw constraintErr;
          }
        }
        if (!requestingPeer || activePeerIdRef.current !== requestingPeer) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getAudioTracks()[0] ?? null;
        if (!track) {
          setMicError('No microphone audio track was returned by the browser.');
          return;
        }
        localAudioTrackRef.current = track;
        isMutedRef.current = false;
        pushToTalkRef.current = false;
        setPushToTalkActive(false);
        track.enabled = true;
        setMicGranted(true);
        setIsMuted(false);
        setLocalAudioStream(new MediaStream([track]));
        setSelectedMicId(track.getSettings?.().deviceId ?? '');

        for (const pc of connectionsRef.current.values()) {
          pc.setMuted(false);
          await pc.setLocalAudioTrack(track);
        }

        // Post-consent ONLY: enumerate available microphones after explicit user mic grant.
        if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const mics = devices
              .filter((d) => d.kind === 'audioinput' && d.deviceId)
              .map((d, idx) => ({
                deviceId: d.deviceId,
                label: d.label?.trim() || `Microphone ${idx + 1}`,
              }));
            setAudioInputDevices(mics);
          } catch {
            // Ignore enumerateDevices failure on restricted browsers.
          }
        }
      } catch (err) {
        const name = err instanceof Error ? err.name : 'PermissionError';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          let permState: string | null = null;
          try {
            const status = await navigator.permissions?.query({
              name: 'microphone' as PermissionName,
            });
            permState = status?.state ?? null;
          } catch {
            // Permissions API unavailable on some browsers (e.g. Safari).
          }

          if (permState === 'denied') {
            setMicError(
              'Microphone is currently blocked for this site (the browser will not re-prompt automatically). Tap the tune/lock icon in the address bar → Permissions → allow Microphone, then tap Unmute again.'
            );
          } else {
            setMicError(
              'The browser blocked microphone access without showing a prompt. If you opened this inside a messaging app (like WhatsApp), open the link in Chrome or Safari. Otherwise, check that Chrome/Safari has Microphone permission enabled in your phone’s system Settings.'
            );
          }
        } else if (name === 'NotFoundError') {
          setMicError('No microphone device was found on this device.');
        } else if (name === 'NotReadableError' || name === 'AbortError') {
          setMicError('Microphone is busy in another app. Close the other call/recorder and try again.');
        } else {
          setMicError('Could not start microphone capture. Check your browser audio settings.');
        }
      }
      return;
    }

    const nextMuted = !isMutedRef.current;
    isMutedRef.current = nextMuted;
    pushToTalkRef.current = false;
    setPushToTalkActive(false);
    localAudioTrackRef.current.enabled = !nextMuted;
    setIsMuted(nextMuted);

    for (const pc of connectionsRef.current.values()) {
      pc.setMuted(nextMuted);
    }
  }, []);

  /**
   * Push-to-Talk: temporarily unmutes ONLY if mic permission was already granted and the user is muted.
   * Never calls getUserMedia and never overrides explicit mute state on reconnect.
   */
  const setPushToTalk = useCallback((active: boolean) => {
    const track = localAudioTrackRef.current;
    if (!track) return;
    if (active) {
      if (!isMutedRef.current || pushToTalkRef.current) return;
      pushToTalkRef.current = true;
      setPushToTalkActive(true);
      track.enabled = true;
      for (const pc of connectionsRef.current.values()) {
        pc.setMuted(false);
      }
    } else {
      if (!pushToTalkRef.current) return;
      pushToTalkRef.current = false;
      setPushToTalkActive(false);
      track.enabled = !isMutedRef.current;
      for (const pc of connectionsRef.current.values()) {
        pc.setMuted(isMutedRef.current);
      }
    }
  }, []);

  /**
   * Post-consent microphone switcher: replaces the active audio track on all peer senders without renegotiation drops.
   */
  const selectAudioInput = useCallback(async (deviceId: string) => {
    const currentTrack = localAudioTrackRef.current;
    if (!currentTrack || !deviceId || !navigator.mediaDevices?.getUserMedia) return;
    setMicError(null);
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: deviceId },
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: { ideal: 1 },
          },
          video: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { ideal: deviceId } },
          video: false,
        });
      }
      const nextTrack = stream.getAudioTracks()[0] ?? null;
      if (!nextTrack) return;
      const shouldBeEnabled = !isMutedRef.current || pushToTalkRef.current;
      nextTrack.enabled = shouldBeEnabled;
      localAudioTrackRef.current = nextTrack;
      setLocalAudioStream(new MediaStream([nextTrack]));
      setSelectedMicId(nextTrack.getSettings?.().deviceId || deviceId);
      for (const pc of connectionsRef.current.values()) {
        await pc.setLocalAudioTrack(nextTrack);
      }
      currentTrack.stop();
    } catch {
      setMicError('Could not switch microphone input. Keeping the previous microphone.');
    }
  }, []);

  const syncFaceToPeers = useCallback((track: MediaStreamTrack | null) => {
    const effectiveMuted = isMutedRef.current && !pushToTalkRef.current;
    for (const pc of connectionsRef.current.values()) {
      pc.enableHangout();
      pc.hangout.setQualityProfile(roomModeRef.current === 'call' ? 'call' : 'standard');
      pc.hangout.setFace(track, effectiveMuted);
    }
  }, []);

  const refreshVideoInputsPostConsent = useCallback(async () => {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices
        .filter((d) => d.kind === 'videoinput' && d.deviceId)
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label?.trim() || `Camera ${idx + 1}`,
        }));
      setVideoInputDevices(cams);
    } catch {
      // Ignore enumerateDevices failure on restricted browsers.
    }
  }, []);

  const stopFaceCamera = useCallback(() => {
    const existing = localFaceTrackRef.current;
    if (existing) {
      existing.onended = null;
      existing.stop();
      localFaceTrackRef.current = null;
    }
    setLocalFaceStream(null);
    setFaceCameraActive(false);
    setFaceCameraError(null);
    syncFaceToPeers(null);
  }, [syncFaceToPeers]);

  const applyNewFaceTrack = useCallback(
    (track: MediaStreamTrack, nextFacing: 'user' | 'environment') => {
      const prev = localFaceTrackRef.current;
      localFaceTrackRef.current = track;
      facingModeRef.current = nextFacing;
      setFacingMode(nextFacing);
      setSelfMirrored(nextFacing === 'user');
      setSelectedCameraId(track.getSettings?.().deviceId ?? '');
      setLocalFaceStream(new MediaStream([track]));
      setFaceCameraActive(true);
      track.onended = () => {
        if (localFaceTrackRef.current === track) {
          stopFaceCamera();
        }
      };
      syncFaceToPeers(track);
      if (prev && prev !== track) {
        prev.onended = null;
        prev.stop();
      }
    },
    [stopFaceCamera, syncFaceToPeers]
  );

  const toggleFaceCamera = useCallback(async () => {
    setFaceCameraError(null);
    if (localFaceTrackRef.current) {
      stopFaceCamera();
      return;
    }
    const requestingPeer = activePeerIdRef.current;
    if (!window.isSecureContext) {
      setFaceCameraError('Camera access requires an HTTPS connection.');
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setFaceCameraError('Camera capture is unavailable in this browser.');
      return;
    }
    setFaceCameraBusy(true);
    try {
      const isCall = roomModeRef.current === 'call';
      const targetFacing = facingModeRef.current;
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: targetFacing },
            width: { ideal: isCall ? 1280 : 640 },
            height: { ideal: isCall ? 720 : 360 },
            frameRate: { ideal: isCall ? 24 : 15, max: 30 },
          },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      const track = stream.getVideoTracks()[0] ?? null;
      if (!track || !requestingPeer || activePeerIdRef.current !== requestingPeer) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      applyNewFaceTrack(track, targetFacing);
      // Post-consent ONLY: enumerate available cameras after explicit user camera grant.
      void refreshVideoInputsPostConsent();
    } catch {
      setFaceCameraError(
        'Camera access was blocked or unavailable. Check browser permissions and try again.'
      );
    } finally {
      setFaceCameraBusy(false);
    }
  }, [applyNewFaceTrack, refreshVideoInputsPostConsent, stopFaceCamera]);

  const flipCamera = useCallback(async () => {
    if (!localFaceTrackRef.current || !navigator.mediaDevices?.getUserMedia) return;
    setFaceCameraError(null);
    setFaceCameraBusy(true);
    const nextFacing: 'user' | 'environment' =
      facingModeRef.current === 'user' ? 'environment' : 'user';
    try {
      const isCall = roomModeRef.current === 'call';
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: nextFacing },
            width: { ideal: isCall ? 1280 : 640 },
            height: { ideal: isCall ? 720 : 360 },
            frameRate: { ideal: isCall ? 24 : 15, max: 30 },
          },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: nextFacing },
          audio: false,
        });
      }
      const track = stream.getVideoTracks()[0] ?? null;
      if (!track) return;
      applyNewFaceTrack(track, nextFacing);
      void refreshVideoInputsPostConsent();
    } catch {
      setFaceCameraError('Could not switch camera facing mode on this device.');
    } finally {
      setFaceCameraBusy(false);
    }
  }, [applyNewFaceTrack, refreshVideoInputsPostConsent]);

  const selectVideoInput = useCallback(
    async (deviceId: string) => {
      if (!localFaceTrackRef.current || !deviceId || !navigator.mediaDevices?.getUserMedia) return;
      setFaceCameraError(null);
      setFaceCameraBusy(true);
      try {
        const isCall = roomModeRef.current === 'call';
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: { exact: deviceId },
              width: { ideal: isCall ? 1280 : 640 },
              height: { ideal: isCall ? 720 : 360 },
              frameRate: { ideal: isCall ? 24 : 15, max: 30 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { ideal: deviceId } },
            audio: false,
          });
        }
        const track = stream.getVideoTracks()[0] ?? null;
        if (!track) return;
        const reportedFacing = track.getSettings?.().facingMode;
        const resolvedFacing: 'user' | 'environment' =
          reportedFacing === 'environment' ? 'environment' : 'user';
        applyNewFaceTrack(track, resolvedFacing);
      } catch {
        setFaceCameraError('Could not switch camera input. Keeping the previous camera.');
      } finally {
        setFaceCameraBusy(false);
      }
    },
    [applyNewFaceTrack]
  );

  const toggleSelfMirror = useCallback(() => {
    setSelfMirrored((prev) => !prev);
  }, []);

  const broadcastStudyControl = useCallback((payload: object) => {
    const serialized = JSON.stringify(payload);
    for (const ch of inkChannelsRef.current.values()) {
      if (ch.readyState === 'open') {
        ch.send(serialized);
      }
    }
  }, []);

  const publishTimerState = useCallback(
    (next: StudyTimerState) => {
      studyTimerRef.current = next;
      setStudyTimer(next);
      broadcastStudyControl({
        v: STUDY_TIMER_PROTOCOL_VERSION,
        type: 'study-timer',
        state: next,
      });
    },
    [broadcastStudyControl]
  );

  const selectTimerPreset = useCallback(
    (durationMs: number, phaseLabel: string) => {
      if (!isHostRef.current) return;
      publishTimerState(resetTimerState(studyTimerRef.current, { durationMs, phaseLabel }));
    },
    [publishTimerState]
  );

  const startStudyTimer = useCallback(() => {
    if (!isHostRef.current) return;
    publishTimerState(startTimerState(studyTimerRef.current, Date.now()));
  }, [publishTimerState]);

  const pauseStudyTimer = useCallback(() => {
    if (!isHostRef.current) return;
    publishTimerState(pauseTimerState(studyTimerRef.current, Date.now()));
  }, [publishTimerState]);

  const resetStudyTimer = useCallback(() => {
    if (!isHostRef.current) return;
    publishTimerState(resetTimerState(studyTimerRef.current));
  }, [publishTimerState]);

  const toggleRaiseHand = useCallback(() => {
    const me = activePeerIdRef.current;
    if (!me) return;
    const nextRaised = !raisedHandsRef.current[me];
    const nextMap = { ...raisedHandsRef.current };
    if (nextRaised) {
      nextMap[me] = true;
    } else {
      delete nextMap[me];
    }
    raisedHandsRef.current = nextMap;
    setRaisedHands(nextMap);
    raiseHandSeqRef.current += 1;
    broadcastStudyControl({
      v: STUDY_TIMER_PROTOCOL_VERSION,
      type: 'raise-hand',
      raised: nextRaised,
      seq: raiseHandSeqRef.current,
    });
  }, [broadcastStudyControl]);

  /** Adds approved pages to the deck or replaces retaken ones, then delivers each photo. */
  const publishPages = useCallback(
    async (items: readonly PublishItem[]): Promise<boolean> => {
      setTransferError(null);
      if (!activePeerId || items.length === 0) return false;
      for (const item of items) {
        if (!isAllowedImageMimeType(item.mimeType)) {
          setTransferError('Only PNG, JPEG, and WebP images are supported.');
          return false;
        }
        if (item.bytes.byteLength === 0 || item.bytes.byteLength > MAX_PAGE_BYTES) {
          setTransferError('Image exceeds the 2 MiB pilot limit.');
          return false;
        }
      }
      if (openTransfersRef.current.size === 0) {
        setTransferError('Wait for a peer DataChannel to connect before sending a page.');
        return false;
      }

      const prepared = await Promise.all(
        items.map(async (item) => {
          const bytes = new Uint8Array(item.bytes);
          const blob = new Blob([bytes.buffer], { type: item.mimeType });
          return { ...item, bytes, blob, size: await decodeImageDimensions(blob) };
        })
      );

      // Pages of students who left stay visible but do not use up the limit.
      if (activePeerIdRef.current !== activePeerId) return false;
      const counted = deckRef.current
        .list()
        .filter((p) => p.publisherId === activePeerId || peersMapRef.current.has(p.publisherId));
      const isRetake = (item: PublishItem) =>
        deckRef.current.ownPages(activePeerId).some((p) => p.meta.pageId === item.replacesPageId);
      if (counted.length + prepared.filter((item) => !isRetake(item)).length > MAX_DECK_PAGES) {
        setTransferError(`A deck holds up to ${MAX_DECK_PAGES} pages. Remove a page first.`);
        return false;
      }

      const records: OutboundTransferView[] = [];
      for (const item of prepared) {
        const size = { ...item.size, orientation: 0 as const };
        let meta = item.replacesPageId
          ? deckRef.current.retake(activePeerId, item.replacesPageId, size)
          : null;
        if (!meta) {
          meta = { roomEpoch, pageId: makeShortId('page'), pageRevision: 1, ...size };
          if (!deckRef.current.add(activePeerId, meta)) continue;
        }
        const key = pageKey(meta);
        imagesRef.current.set(key, {
          fromPeerId: activePeerId,
          bytes: item.bytes,
          mimeType: item.mimeType as AllowedImageMimeType,
          objectUrl: URL.createObjectURL(item.blob),
          receivedAt: new Date().toLocaleTimeString(),
        });
        records.push({
          key,
          pageId: meta.pageId,
          label: item.label,
          byteLength: item.bytes.byteLength,
          recipients: {},
        });
      }

      setOutboundTransfers((prev) => {
        const replaced = prev.map((old) => records.find((r) => r.pageId === old.pageId) ?? old);
        return [...records.filter((r) => !prev.some((old) => old.pageId === r.pageId)), ...replaced];
      });
      // Classmates learn the page list first, so ink works as soon as each photo lands.
      sendDeckState(inkChannelsRef.current.keys(), false);
      settleDeck();
      showPage(records[0]?.pageId ?? viewedRef.current);

      const recipients = [...openTransfersRef.current];
      for (const { key } of records) {
        for (const peerId of recipients) void sendToRecipient(key, peerId);
      }
      return true;
    },
    [activePeerId, roomEpoch, sendDeckState, sendToRecipient, settleDeck, showPage]
  );

  const changeOwnDeck = useCallback(
    (change: (deck: StudyDeck, me: string) => readonly string[] | null) => {
      if (!activePeerId) return;
      const removed = change(deckRef.current, activePeerId);
      if (!removed) return;
      sendDeckState(inkChannelsRef.current.keys(), false);
      settleDeck(removed);
    },
    [activePeerId, sendDeckState, settleDeck]
  );

  const movePage = useCallback(
    (pageId: string, delta: number) =>
      changeOwnDeck((current, me) => (current.move(me, pageId, delta) ? [] : null)),
    [changeOwnDeck]
  );

  const removePage = useCallback(
    (pageId: string) =>
      changeOwnDeck((current, me) => (current.remove(me, pageId) ? [pageId] : null)),
    [changeOwnDeck]
  );

  /** Takes this student's pages away from everyone and ends their live desk. */
  const closeDeck = useCallback(() => {
    stopLiveDesk();
    changeOwnDeck((current, me) => {
      const ids = current.ownPages(me).map((p) => p.meta.pageId);
      for (const id of ids) current.remove(me, id);
      return ids;
    });
  }, [changeOwnDeck, stopLiveDesk]);

  const retryTransfer = useCallback(
    (key: string, peerId: string) => {
      setTransferError(null);
      return sendToRecipient(key, peerId);
    },
    [sendToRecipient]
  );

  const pageEnvelope = (page: DeckPage) => ({
    v: INK_PROTOCOL_VERSION,
    roomEpoch: page.meta.roomEpoch,
    pageId: page.meta.pageId,
    pageRevision: page.meta.pageRevision,
  });

  const commitStroke = useCallback(
    (page: DeckPage | null, stroke: InkStroke): boolean => {
      if (!page || !activePeerId || page.blind.isPublicInkLocked()) return false;
      const msg = {
        ...pageEnvelope(page),
        type: 'stroke-commit' as const,
        stroke: { ...stroke, authorPeerId: activePeerId },
      };
      if (!page.ink.applyStrokeCommit(msg)) return false;
      refresh();
      broadcastOnInkChannels(msg);
      return true;
    },
    [activePeerId, broadcastOnInkChannels, refresh]
  );

  const undoStroke = useCallback(
    (page: DeckPage | null, strokeId?: string): boolean => {
      if (!page || !activePeerId || page.blind.isPublicInkLocked()) return false;
      const targetId = strokeId ?? page.ink.findLatestStrokeIdByAuthor(activePeerId);
      if (!targetId) return false;
      const msg = {
        ...pageEnvelope(page),
        type: 'stroke-undo' as const,
        strokeId: targetId,
        authorPeerId: activePeerId,
      };
      if (!page.ink.applyStrokeUndo(msg)) return false;
      refresh();
      broadcastOnInkChannels(msg);
      return true;
    },
    [activePeerId, broadcastOnInkChannels, refresh]
  );

  const movePointer = useCallback(
    (page: DeckPage | null, x: number, y: number, color: string): boolean => {
      if (!page || !activePeerId || page.blind.isPublicInkLocked()) return false;
      broadcastOnPointerChannels({
        ...pageEnvelope(page),
        type: 'pointer-move',
        peerId: activePeerId,
        nickname: localNickname,
        x,
        y,
        color,
        ts: Date.now(),
      });
      return true;
    },
    [activePeerId, broadcastOnPointerChannels, localNickname]
  );

  const commitLocalStroke = useCallback(
    (stroke: InkStroke) => {
      commitStroke(viewedPage(), stroke);
    },
    [commitStroke, viewedPage]
  );

  const undoLocalStroke = useCallback(
    (strokeId?: string) => {
      undoStroke(viewedPage(), strokeId);
    },
    [undoStroke, viewedPage]
  );

  const sendLocalPointer = useCallback(
    (x: number, y: number) => {
      movePointer(viewedPage(), x, y, '#ef4444');
    },
    [movePointer, viewedPage]
  );

  const clearLocalPointer = useCallback(() => {
    const page = viewedPage();
    if (!page || !activePeerId) return;
    broadcastOnPointerChannels({
      ...pageEnvelope(page),
      type: 'pointer-clear',
      peerId: activePeerId,
    });
  }, [activePeerId, broadcastOnPointerChannels, viewedPage]);

  /** The phone names its page, so a stroke finished during a page switch lands correctly. */
  const phonePage = useCallback(
    (
      msg: CompanionStrokeCommitMessage | CompanionStrokeUndoMessage | CompanionPointerMessage,
      expectedPairGen: number
    ): DeckPage | null => {
      const page = deckRef.current.get(msg.pageId);
      return page &&
        msg.pairGen === expectedPairGen &&
        msg.roomEpoch === page.meta.roomEpoch &&
        msg.pageRevision === page.meta.pageRevision
        ? page
        : null;
    },
    []
  );

  const relayCompanionStroke = useCallback(
    (msg: CompanionStrokeCommitMessage, expectedPairGen: number): boolean => {
      const page = phonePage(msg, expectedPairGen);
      const stamped =
        page && validateAndStampCompanionStroke(msg, expectedPairGen, activePeerId ?? '', page.meta);
      return stamped ? commitStroke(page, stamped.stroke) : false;
    },
    [activePeerId, commitStroke, phonePage]
  );

  const relayCompanionUndo = useCallback(
    (msg: CompanionStrokeUndoMessage, expectedPairGen: number): boolean =>
      undoStroke(phonePage(msg, expectedPairGen), msg.strokeId),
    [phonePage, undoStroke]
  );

  const relayCompanionPointer = useCallback(
    (msg: CompanionPointerMessage, expectedPairGen: number): boolean =>
      movePointer(phonePage(msg, expectedPairGen), msg.x, msg.y, msg.color),
    [movePointer, phonePage]
  );

  // Blind Pin actions apply to the page on screen (over `study-ink`, zero signaling traffic).
  const startBlindRound = useCallback(() => {
    const page = viewedPage();
    if (!page || !activePeerId || !isHost) return;
    if (deckRef.current.list().some((p) => p.blind.getRound()?.phase === 'collecting')) return;
    const participants = new Set([activePeerId, ...peersMapRef.current.keys()]);
    const msg = {
      ...pageEnvelope(page),
      type: 'blind-round-start' as const,
      roundId: makeShortId('rnd'),
      hostPeerId: activePeerId,
      participants: [...participants],
    };
    if (page.blind.applyRoundStart(msg, activePeerId)) {
      refresh();
      broadcastOnInkChannels(msg);
    }
  }, [activePeerId, broadcastOnInkChannels, isHost, refresh, viewedPage]);

  const updateBlindLocalDraft = useCallback(
    (patch: Partial<Omit<LocalBlindPinDraft, 'lockedStatus'>>) => {
      viewedPage()?.blind.updateLocalDraft(patch);
      refresh();
    },
    [refresh, viewedPage]
  );

  const lockBlindStatus = useCallback(
    (status: 'ready' | 'pass') => {
      const msg = activePeerId && viewedPage()?.blind.lockLocalStatus(activePeerId, status);
      if (msg) {
        refresh();
        broadcastOnInkChannels(msg);
      }
    },
    [activePeerId, broadcastOnInkChannels, refresh, viewedPage]
  );

  const revealBlindRound = useCallback(
    (allowMissing: boolean) => {
      const page = viewedPage();
      const round = page?.blind.getRound();
      if (!page || !activePeerId || !isHost || round?.phase !== 'collecting') return;
      const pending = page.blind.getPendingOrDisconnectedPeers();
      if (pending.length > 0 && !allowMissing) return;
      const msg = {
        ...pageEnvelope(page),
        type: 'blind-reveal' as const,
        roundId: round.roundId,
        hostPeerId: activePeerId,
        missingPeerIds: pending,
      };
      if (page.blind.applyReveal(msg, activePeerId)) {
        broadcastOnInkChannels(msg);
        const answer = page.blind.buildLocalAnswerMessage(activePeerId);
        if (answer) broadcastOnInkChannels(answer);
        refresh();
      }
    },
    [activePeerId, broadcastOnInkChannels, isHost, refresh, viewedPage]
  );

  const endBlindRound = useCallback(() => {
    const page = viewedPage();
    const round = page?.blind.getRound();
    if (!page || !activePeerId || !isHost || !round) return;
    const msg = {
      ...pageEnvelope(page),
      type: 'blind-round-end' as const,
      roundId: round.roundId,
      hostPeerId: activePeerId,
    };
    if (page.blind.applyRoundEnd(msg, activePeerId)) {
      refresh();
      broadcastOnInkChannels(msg);
    }
  }, [activePeerId, broadcastOnInkChannels, isHost, refresh, viewedPage]);

  const updatePageSummary = useCallback(
    (summary: PageCorrectionSummary) => {
      const page = viewedPage();
      if (!page) return;
      const msg = { ...pageEnvelope(page), type: 'blind-summary-update' as const, summary };
      if (page.blind.applySummaryUpdate(msg)) {
        refresh();
        broadcastOnInkChannels(msg);
      }
    },
    [broadcastOnInkChannels, refresh, viewedPage]
  );

  // Aggregate high-level P2P state for the UI badge.
  const stateValues = Object.values(peerStates);
  const overallRtcState: PeerConnectionState =
    stateValues.length === 0
      ? 'idle'
      : stateValues.every((state) => state === 'connected')
        ? 'connected'
        : stateValues.includes('reconnecting')
          ? 'reconnecting'
          : stateValues.includes('connecting')
            ? 'connecting'
            : stateValues.includes('failed')
              ? 'failed'
              : 'disconnected';

  const hasOpenDataChannel = Object.values(channelOpenByPeer).some(Boolean);
  const viewed = deck.find((page) => page.pageId === viewedPageId) ?? null;
  const activeSharedPage = useMemo<ActiveSharedPageView | null>(
    () =>
      viewed?.image
        ? {
            meta: viewed.meta,
            objectUrl: viewed.image.objectUrl,
            bytes: viewed.image.bytes,
            mimeType: viewed.image.mimeType,
          }
        : null,
    [viewed?.image, viewed?.meta]
  );
  const featuredId = Object.keys(remoteLives).sort()[0];
  const remoteLiveDesk = featuredId ? remoteLives[featuredId]! : null;

  return {
    isMuted,
    micGranted,
    micError,
    localAudioStream,
    pushToTalkActive,
    audioInputDevices,
    selectedMicId,
    localFaceStream,
    faceCameraActive,
    faceCameraBusy,
    faceCameraError,
    facingMode,
    selfMirrored,
    videoInputDevices,
    selectedCameraId,
    canFlipCamera: videoInputDevices.length > 1 || facingMode === 'environment' || faceCameraActive,
    remoteFaceStreams,
    remoteFaceActive,
    remoteMicMuted,
    studyTimer,
    raisedHands,
    isHandRaised: activePeerId ? Boolean(raisedHands[activePeerId]) : false,
    overallRtcState,
    peerStates,
    releaseSession,
    links: connectionsRef.current,
    diagnosticPeers: () => Array.from(connectionsRef.current, ([id, pc]) => ({
      ...pc.diagnosticStates(), routeClass: routes[id] ?? 'unverified',
    })),
    hasOpenDataChannel,
    remoteStreams,
    routes,
    relayNotices,
    handleTurnMessage,
    retryDirect,
    roomLocal,
    outboundTransfers,
    transferError,
    deck,
    viewedPageId,
    presenterPageId,
    activeSharedPage,
    inkStrokes: viewed?.strokes ?? [],
    remotePointers,
    blindRound: viewed?.round ?? null,
    blindLocalDraft: viewed?.localDraft ?? THINKING,
    isInkLocked: viewed?.round?.phase === 'collecting',
    pageSummary: viewed?.summary ?? EMPTY_CORRECTION_SUMMARY,
    liveDesk,
    liveNotice,
    remoteLiveDesk,
    remoteLiveStream: featuredId ? (liveStreams[featuredId] ?? null) : null,
    startLiveDesk,
    stopLiveDesk,
    setLiveDeskRotation,
    handleIncomingSignal,
    toggleMic,
    setPushToTalk,
    selectAudioInput,
    toggleFaceCamera,
    stopFaceCamera,
    flipCamera,
    toggleSelfMirror,
    selectVideoInput,
    selectTimerPreset,
    startStudyTimer,
    pauseStudyTimer,
    resetStudyTimer,
    toggleRaiseHand,
    publishPages,
    selectPage,
    movePage,
    removePage,
    closeDeck,
    requestMissingPage,
    retryTransfer,
    commitLocalStroke,
    undoLocalStroke,
    sendLocalPointer,
    clearLocalPointer,
    relayCompanionStroke,
    relayCompanionUndo,
    relayCompanionPointer,
    startBlindRound,
    updateBlindLocalDraft,
    lockBlindStatus,
    revealBlindRound,
    endBlindRound,
    updatePageSummary,
  };
}
