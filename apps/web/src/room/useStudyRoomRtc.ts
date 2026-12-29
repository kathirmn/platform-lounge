import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BlindPinStore,
  EMPTY_CORRECTION_SUMMARY,
  INK_PROTOCOL_VERSION,
  InkPageStore,
  parseBlindPinMessage,
  parseInkMessage,
  validateAndStampCompanionStroke,
  type BlindAnswerMessage,
  type BlindPinRoundState,
  type CompanionPointerMessage,
  type CompanionStrokeCommitMessage,
  type CompanionStrokeUndoMessage,
  type InkStroke,
  type LocalBlindPinDraft,
  type PageCorrectionSummary,
  type RemotePointerState,
  type SharedPageMeta,
} from '@platform-lounge/ink';
import { MAX_ROOM_PARTICIPANTS, type PeerInfo, type ServerSignalingMessage } from '@platform-lounge/protocol';
import {
  allLocal,
  DeliveryLedger,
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

export interface RecipientDeliveryState {
  readonly peerId: string;
  readonly nickname: string;
  readonly status: 'sending' | 'delivered' | 'failed';
  readonly sentChunks: number;
  readonly totalChunks: number;
  readonly reason?: string;
}

export interface OutboundTransferView {
  readonly pageId: string;
  readonly label: string;
  readonly mimeType: AllowedImageMimeType;
  readonly byteLength: number;
  readonly bytes: Uint8Array;
  readonly recipients: Record<string, RecipientDeliveryState>;
}

export interface ReceivedPageView {
  readonly pageId: string;
  readonly transferId: string;
  readonly fromPeerId: string;
  readonly fromNickname: string;
  readonly mimeType: AllowedImageMimeType;
  readonly byteLength: number;
  readonly objectUrl: string;
  readonly receivedAt: string;
}

export interface ActiveSharedPageView {
  readonly meta: SharedPageMeta;
  readonly objectUrl: string;
  readonly bytes: Uint8Array;
  readonly mimeType: AllowedImageMimeType;
  readonly label: string;
}

export interface UseStudyRoomRtcOptions {
  readonly companionRoute: Route | null;
  readonly roomCode: string | null;
  readonly activePeerId: string | null;
  readonly isHost: boolean;
  readonly localNickname: string;
  readonly peers: readonly PeerInfo[];
  readonly signalingConnectionState: ConnectionState;
  readonly clientRef: React.MutableRefObject<SignalingClient | null>;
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
  roomCode,
  companionRoute,
  activePeerId,
  isHost,
  localNickname,
  peers,
  signalingConnectionState,
  clientRef,
}: UseStudyRoomRtcOptions) {
  // Always join muted with camera off; never call getUserMedia on room entry.
  const [isMuted, setIsMuted] = useState(true);
  const [micGranted, setMicGranted] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);

  const [peerStates, setPeerStates] = useState<Record<string, PeerConnectionState>>({});
  const [channelOpenByPeer, setChannelOpenByPeer] = useState<Record<string, boolean>>({});
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [routes, setRoutes] = useState<Record<string, Route>>({});
  const [relayNotices, setRelayNotices] = useState<Record<string, RelayNotice | null>>({});
  const [votes, setVotes] = useState<Record<string, number>>({});
  const ledger = useRef(new DeliveryLedger());
  const earlyAnswers = useRef(new Map<string, BlindAnswerMessage>());

  const [outboundTransfers, setOutboundTransfers] = useState<readonly OutboundTransferView[]>([]);
  const [receivedPages, setReceivedPages] = useState<readonly ReceivedPageView[]>([]);
  const [transferError, setTransferError] = useState<string | null>(null);

  // Phase 4A shared page + ink state
  const [activeSharedPage, setActiveSharedPage] = useState<ActiveSharedPageView | null>(null);
  const [inkStrokes, setInkStrokes] = useState<readonly InkStroke[]>([]);
  const [remotePointers, setRemotePointers] = useState<readonly RemotePointerState[]>([]);

  // Phase 4C Blind Pin & revision summary state
  const [blindRound, setBlindRound] = useState<BlindPinRoundState | null>(null);
  const [blindLocalDraft, setBlindLocalDraft] = useState<LocalBlindPinDraft>({
    lockedStatus: 'thinking',
  });
  const [pageSummary, setPageSummary] = useState<PageCorrectionSummary>({
    ...EMPTY_CORRECTION_SUMMARY,
  });

  const peersMapRef = useRef<Map<string, PeerInfo>>(new Map());
  const connectionsRef = useRef<Map<string, StudyPeerConnection>>(new Map());
  const transfersRef = useRef<Map<string, PageTransferSession>>(new Map());
  const inkChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const pointerChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  // Reliable ink can arrive while the still is decoding or awaiting a targeted retry.
  const pendingInk = useRef<InkPageStore>(new InkPageStore());
  const inkStoreRef = useRef<InkPageStore>(new InkPageStore());
  const blindPinStoreRef = useRef<BlindPinStore>(new BlindPinStore());
  const activePeerIdRef = useRef<string | null>(activePeerId);
  activePeerIdRef.current = activePeerId;
  const pageRevisionRef = useRef<number>(0);
  const activeSharedPageRef = useRef<ActiveSharedPageView | null>(null);
  const receivedPageCacheRef = useRef<
    Map<
      string,
      {
        bytes: Uint8Array;
        mimeType: AllowedImageMimeType;
        objectUrl: string;
        width: number;
        height: number;
        label: string;
      }
    >
  >(new Map());
  const pendingPageActiveRef = useRef<Map<string, SharedPageMeta>>(new Map());
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const isMutedRef = useRef(true);
  const objectUrlsRef = useRef<string[]>([]);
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
    }
    peersMapRef.current = nextMap;
    setVotes({});
  }, [peers]);

  const syncInkStateFromStore = useCallback(() => {
    setInkStrokes(inkStoreRef.current.getStrokes());
    setRemotePointers(inkStoreRef.current.getRemotePointers());
  }, []);

  const syncBlindStateFromStore = useCallback(() => {
    setBlindRound(blindPinStoreRef.current.getRound());
    setBlindLocalDraft(blindPinStoreRef.current.getLocalDraft());
    setPageSummary(blindPinStoreRef.current.getSummary());
  }, []);

  const activateSharedPage = useCallback(
    (next: ActiveSharedPageView) => {
      if (next.meta.roomEpoch !== roomEpoch || next.meta.pageRevision < pageRevisionRef.current) return;
      earlyAnswers.current.clear();
      activeSharedPageRef.current = next;
      if (pendingInk.current.getActivePage()?.pageId === next.meta.pageId &&
          pendingInk.current.getActivePage()?.pageRevision === next.meta.pageRevision) {
        inkStoreRef.current = pendingInk.current;
        pendingInk.current = new InkPageStore();
      } else {
        inkStoreRef.current.setActivePage(next.meta);
      }
      blindPinStoreRef.current.setActivePage(next.meta);
      setActiveSharedPage(next);
      syncInkStateFromStore();
      syncBlindStateFromStore();
    },
    [roomEpoch, syncBlindStateFromStore, syncInkStateFromStore]
  );

  // Prune expired remote pointers while any are visible.
  useEffect(() => {
    if (remotePointers.length === 0) {
      return;
    }
    const id = setInterval(() => {
      if (inkStoreRef.current.pruneExpiredPointers(Date.now(), POINTER_TTL_MS)) {
        setRemotePointers(inkStoreRef.current.getRemotePointers());
      }
    }, 400);
    return () => clearInterval(id);
  }, [remotePointers.length]);

  const broadcastOnInkChannels = useCallback((payload: unknown) => {
    const raw = JSON.stringify(payload);
    for (const channel of inkChannelsRef.current.values()) {
      if (channel.readyState === 'open') {
        try {
          channel.send(raw);
        } catch {
          // Ignore transient send errors on closing channel.
        }
      }
    }
  }, []);

  const broadcastOnPointerChannels = useCallback((payload: unknown) => {
    const raw = JSON.stringify(payload);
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

  const attachInkChannel = useCallback(
    (remotePeerId: string, channel: RTCDataChannel) => {
      inkChannelsRef.current.set(remotePeerId, channel);

      const syncActivePageOnOpen = () => {
        if (channel.readyState !== 'open') {
          return;
        }
        const current = activeSharedPageRef.current;
        if (current) {
          channel.send(
            JSON.stringify({
              v: INK_PROTOCOL_VERSION,
              type: 'page-active',
              roomEpoch: current.meta.roomEpoch,
              pageId: current.meta.pageId,
              pageRevision: current.meta.pageRevision,
              width: current.meta.width,
              height: current.meta.height,
              orientation: current.meta.orientation,
            })
          );
          for (const stroke of inkStoreRef.current.getStrokes()) {
            if (stroke.authorPeerId !== activePeerIdRef.current) continue;
            channel.send(
              JSON.stringify({
                v: INK_PROTOCOL_VERSION,
                type: 'stroke-commit',
                roomEpoch: current.meta.roomEpoch,
                pageId: current.meta.pageId,
                pageRevision: current.meta.pageRevision,
                stroke,
              })
            );
          }
        }
      };

      const onMessage = (event: MessageEvent<unknown>) => {
        if (typeof event.data !== 'string') {
          return;
        }

        if (inkChannelsRef.current.get(remotePeerId) !== channel) return;
        if (event.data === 'nonlocal' || event.data.startsWith('local:')) {
          const matches = event.data === 'local:' + [...peersMapRef.current.keys()].sort().join(',');
          setVotes((prev) => ({ ...prev, [remotePeerId]: matches ? performance.now() + 5000 : 0 }));
          return;
        }

        // First check Phase 4C Blind Pin messages on the reliable `study-ink` channel.
        const blindMsg = parseBlindPinMessage(event.data);
        if (blindMsg) {
          if (blindMsg.type === 'blind-round-start') {
            if (peersMapRef.current.get(remotePeerId)?.role !== 'host') return;
            if (blindPinStoreRef.current.applyRoundStart(blindMsg, remotePeerId)) {
              earlyAnswers.current.clear();
              syncBlindStateFromStore();
            }
          } else if (blindMsg.type === 'blind-status') {
            if (blindPinStoreRef.current.applyPeerStatus(blindMsg, remotePeerId)) {
              syncBlindStateFromStore();
            }
          } else if (blindMsg.type === 'blind-reveal') {
            if (blindPinStoreRef.current.applyReveal(blindMsg, remotePeerId)) {
              // Answers on another edge may beat the host's reveal. Never display them early.
              for (const [id, answer] of earlyAnswers.current) {
                blindPinStoreRef.current.applyRevealedAnswer(answer, id);
              }
              earlyAnswers.current.clear();
              const myId = activePeerIdRef.current;
              if (myId) {
                const answerMsg = blindPinStoreRef.current.buildLocalAnswerMessage(myId);
                if (answerMsg) {
                  broadcastOnInkChannels(answerMsg);
                }
              }
              syncBlindStateFromStore();
            }
          } else if (blindMsg.type === 'blind-answer') {
            const round = blindPinStoreRef.current.getRound();
            if (round?.phase === 'collecting' && round.roundId === blindMsg.roundId &&
                blindMsg.peerId === remotePeerId) {
              earlyAnswers.current.set(remotePeerId, blindMsg);
            } else if (blindPinStoreRef.current.applyRevealedAnswer(blindMsg, remotePeerId)) {
              syncBlindStateFromStore();
            }
          } else if (blindMsg.type === 'blind-round-end') {
            if (blindPinStoreRef.current.applyRoundEnd(blindMsg, remotePeerId)) {
              syncBlindStateFromStore();
            }
          } else if (blindMsg.type === 'blind-summary-update') {
            if (blindPinStoreRef.current.applySummaryUpdate(blindMsg)) {
              syncBlindStateFromStore();
            }
          }
          return;
        }

        const msg = parseInkMessage(event.data);
        if (!msg) {
          return;
        }

        if (msg.type === 'page-active') {
          if (msg.roomEpoch !== roomEpoch || msg.pageRevision < pageRevisionRef.current) return;
          const meta: SharedPageMeta = {
            roomEpoch: msg.roomEpoch,
            pageId: msg.pageId,
            pageRevision: msg.pageRevision,
            width: msg.width,
            height: msg.height,
            orientation: msg.orientation,
          };
          if (activeSharedPageRef.current?.meta.pageId !== meta.pageId) {
            pendingInk.current.setActivePage(meta);
          }
          pendingPageActiveRef.current.set(meta.pageId, meta);
          pageRevisionRef.current = Math.max(pageRevisionRef.current, meta.pageRevision);
          const cached = receivedPageCacheRef.current.get(meta.pageId);
          if (cached) {
            const currentMeta = activeSharedPageRef.current?.meta;
            const samePage =
              currentMeta &&
              currentMeta.pageId === meta.pageId &&
              currentMeta.pageRevision === meta.pageRevision;
            if (!samePage) {
              activateSharedPage({
                meta,
                objectUrl: cached.objectUrl,
                bytes: cached.bytes,
                mimeType: cached.mimeType,
                label: cached.label,
              });
            }
          }
          return;
        }

        if (msg.type === 'stroke-commit') {
          if (blindPinStoreRef.current.isPublicInkLocked()) {
            return;
          }
          // Stamp remotePeerId so a peer cannot spoof another student's authorPeerId.
          const stampedMsg = {
            ...msg,
            stroke: {
              ...msg.stroke,
              authorPeerId: remotePeerId,
            },
          };
          if (pendingInk.current.applyStrokeCommit(stampedMsg)) return;
          if (inkStoreRef.current.applyStrokeCommit(stampedMsg)) {
            syncInkStateFromStore();
          }
          return;
        }

        if (msg.type === 'stroke-undo') {
          if (blindPinStoreRef.current.isPublicInkLocked()) {
            return;
          }
          const undo = { ...msg, authorPeerId: remotePeerId };
          if (pendingInk.current.applyStrokeUndo(undo)) return;
          if (inkStoreRef.current.applyStrokeUndo(undo)) {
            syncInkStateFromStore();
          }
        }
      };

      channel.addEventListener('open', syncActivePageOnOpen);
      channel.addEventListener('message', onMessage);
      syncActivePageOnOpen();
    },
    [activateSharedPage, broadcastOnInkChannels, roomEpoch, syncBlindStateFromStore, syncInkStateFromStore]
  );

  const attachPointerChannel = useCallback(
    (remotePeerId: string, channel: RTCDataChannel) => {
      pointerChannelsRef.current.set(remotePeerId, channel);
      const onMessage = (event: MessageEvent<unknown>) => {
        if (typeof event.data !== 'string') {
          return;
        }
        const msg = parseInkMessage(event.data);
        if (!msg) {
          return;
        }
        if (msg.type === 'pointer-move') {
          const nickname = peersMapRef.current.get(remotePeerId)?.nickname ?? msg.nickname;
          if (
            inkStoreRef.current.applyPointerMove({
              ...msg,
              peerId: remotePeerId,
              nickname,
            })
          ) {
            setRemotePointers(inkStoreRef.current.getRemotePointers());
          }
        } else if (msg.type === 'pointer-clear') {
          if (inkStoreRef.current.applyPointerClear({ ...msg, peerId: remotePeerId })) {
            setRemotePointers(inkStoreRef.current.getRemotePointers());
          }
        }
      };
      channel.addEventListener('message', onMessage);
    },
    []
  );

  const attachTransferSession = useCallback(
    (remotePeerId: string, channel: RTCDataChannel) => {
      transfersRef.current.get(remotePeerId)?.destroy();

      const syncOpen = () => {
        if (transfersRef.current.get(remotePeerId) !== session) return;
        setChannelOpenByPeer((prev) => ({
          ...prev,
          [remotePeerId]: channel.readyState === 'open',
        }));
      };

      const session = new PageTransferSession({
        channel,
        onPageReceived: (page: ReceivedPage) => {
          if (receivedPageCacheRef.current.has(page.pageId)) return;
          const copy = new Uint8Array(page.bytes.byteLength);
          copy.set(page.bytes);
          const blob = new Blob([copy.buffer], { type: page.mimeType });
          const objectUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.push(objectUrl);

          const fromNickname = peersMapRef.current.get(remotePeerId)?.nickname ?? 'Classmate';
          setReceivedPages((prev) => {
            if (prev.some((existing) => existing.pageId === page.pageId)) {
              URL.revokeObjectURL(objectUrl);
              return prev;
            }
            return [
              {
                pageId: page.pageId,
                transferId: page.transferId,
                fromPeerId: remotePeerId,
                fromNickname,
                mimeType: page.mimeType,
                byteLength: page.bytes.byteLength,
                objectUrl,
                receivedAt: new Date().toLocaleTimeString(),
              },
              ...prev,
            ];
          });

          void decodeImageDimensions(blob).then(({ width, height }) => {
            if (transfersRef.current.get(remotePeerId) !== session) return;
            receivedPageCacheRef.current.set(page.pageId, {
              bytes: copy,
              mimeType: page.mimeType,
              objectUrl,
              width,
              height,
              label: `Shared page from ${fromNickname}`,
            });

            // Do not fabricate revisions if the still beats the page-active message.
            const meta = pendingPageActiveRef.current.get(page.pageId);
            if (!meta) return;
            pageRevisionRef.current = Math.max(pageRevisionRef.current, meta.pageRevision);
            activateSharedPage({
              meta,
              objectUrl,
              bytes: copy,
              mimeType: page.mimeType,
              label: `Shared page from ${fromNickname}`,
            });
          });
        },
        onReceiveError: (_transferId, reason) => {
          setTransferError(`Incoming page rejected (${reason}). Sender can retry.`);
        },
      });

      transfersRef.current.set(remotePeerId, session);
      channel.addEventListener('open', syncOpen);
      channel.addEventListener('close', syncOpen);
      syncOpen();
    },
    [activateSharedPage]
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
          onSample: ({ route }) => {
            setRoutes((prev) => prev[remotePeerId] === route ? prev : { ...prev, [remotePeerId]: route });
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
            setPeerStates((prev) => ({ ...prev, [peerId]: nextState }));
          },
          onRemoteAudioStream: (peerId, stream) => {
            setRemoteStreams((prev) => ({ ...prev, [peerId]: stream }));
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

      if (localAudioTrackRef.current) {
        void pc.setLocalAudioTrack(localAudioTrackRef.current);
      }

      return pc;
    },
    [activePeerId, attachInkChannel, attachPointerChannel, attachTransferSession, clientRef]
  );

  // Reconcile only the affected edges of the four-student mesh.
  useEffect(() => {
    if (!activePeerId) {
      for (const session of transfersRef.current.values()) {
        session.destroy();
      }
      transfersRef.current.clear();
      inkChannelsRef.current.clear();
      pointerChannelsRef.current.clear();
      receivedPageCacheRef.current.clear();
      pendingPageActiveRef.current.clear();
      inkStoreRef.current.clear();
      pendingInk.current.clear();
      blindPinStoreRef.current.clear();
      activeSharedPageRef.current = null;
      pageRevisionRef.current = 0;

      for (const pc of connectionsRef.current.values()) {
        pc.close();
      }
      connectionsRef.current.clear();

      if (localAudioTrackRef.current) {
        localAudioTrackRef.current.stop();
        localAudioTrackRef.current = null;
      }

      for (const url of objectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current = [];

      isMutedRef.current = true;
      setIsMuted(true);
      setMicGranted(false);
      setMicError(null);
      setPeerStates({});
      setChannelOpenByPeer({});
      setRemoteStreams({});
      setRoutes({});
      setRelayNotices({});
      ledger.current = new DeliveryLedger();
      earlyAnswers.current.clear();
      setOutboundTransfers([]);
      setReceivedPages([]);
      setTransferError(null);
      setActiveSharedPage(null);
      setInkStrokes([]);
      setRemotePointers([]);
      setBlindRound(null);
      setBlindLocalDraft({ lockedStatus: 'thinking' });
      setPageSummary({ ...EMPTY_CORRECTION_SUMMARY });
      return;
    }

    const remoteIds = studentNeighbors(activePeerId, peers.map((p) => p.peerId));

    // Close connections for peers who left the room.
    for (const [peerId, pc] of connectionsRef.current.entries()) {
      if (!remoteIds.has(peerId)) {
        if (blindPinStoreRef.current.markPeerDisconnected(peerId)) {
          syncBlindStateFromStore();
        }
        transfersRef.current.get(peerId)?.destroy();
        transfersRef.current.delete(peerId);
        inkChannelsRef.current.delete(peerId);
        pointerChannelsRef.current.delete(peerId);
        pc.close();
        connectionsRef.current.delete(peerId);
        setRoutes((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
        setRelayNotices((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
        setPeerStates((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
        setChannelOpenByPeer((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
        setRemoteStreams((prev) => {
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
      }
    }

    // Create connections for remote peers currently in the room.
    for (const remoteId of remoteIds) {
      ensurePeerConnection(remoteId);
    }
  }, [activePeerId, peers, ensurePeerConnection, syncBlindStateFromStore]);

  // Preserve mute state across WebSocket signaling reconnects — never auto-unmute.
  useEffect(() => {
    const prev = prevSigStateRef.current;
    prevSigStateRef.current = signalingConnectionState;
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
  const toggleMic = useCallback(async () => {
    setMicError(null);

    if (!localAudioTrackRef.current) {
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
        const track = stream.getAudioTracks()[0] ?? null;
        if (!track) {
          setMicError('No microphone audio track was returned by the browser.');
          return;
        }
        localAudioTrackRef.current = track;
        isMutedRef.current = false;
        track.enabled = true;
        setMicGranted(true);
        setIsMuted(false);

        for (const pc of connectionsRef.current.values()) {
          pc.setMuted(false);
          await pc.setLocalAudioTrack(track);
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
    localAudioTrackRef.current.enabled = !nextMuted;
    setIsMuted(nextMuted);

    for (const pc of connectionsRef.current.values()) {
      pc.setMuted(nextMuted);
    }
  }, []);

  const attemptTransfer = useCallback(
    async (params: {
      pageId: string;
      peerId: string;
      mimeType: AllowedImageMimeType;
      bytes: Uint8Array;
    }) => {
      const session = transfersRef.current.get(params.peerId);
      const transferId = makeShortId('tx');
      const totalChunks = Math.ceil(params.bytes.byteLength / (session?.getChunkSize() ?? 16384));

      setOutboundTransfers((prev) =>
        prev.map((item) => {
          if (item.pageId !== params.pageId) {
            return item;
          }
          const existingRecipient = item.recipients[params.peerId];
          const nickname =
            existingRecipient?.nickname ??
            peersMapRef.current.get(params.peerId)?.nickname ??
            'Classmate';
          return {
            ...item,
            recipients: {
              ...item.recipients,
              [params.peerId]: {
                peerId: params.peerId,
                nickname,
                status: 'sending',
                sentChunks: 0,
                totalChunks,
              },
            },
          };
        })
      );

      if (!session) {
        setOutboundTransfers((prev) =>
          prev.map((item) =>
            item.pageId === params.pageId
              ? {
                  ...item,
                  recipients: {
                    ...item.recipients,
                    [params.peerId]: {
                      peerId: params.peerId,
                      nickname: peersMapRef.current.get(params.peerId)?.nickname ?? 'Classmate',
                      status: 'failed',
                      sentChunks: 0,
                      totalChunks,
                      reason: 'channel_not_open',
                    },
                  },
                }
              : item
          )
        );
        return false;
      }

      const result = await session.sendPage({
        transferId,
        pageId: params.pageId,
        mimeType: params.mimeType,
        bytes: params.bytes,
      }).catch(() => ({ status: 'failed' as const, reason: 'send_failed' }));

      setOutboundTransfers((prev) =>
        prev.map((item) => {
          if (item.pageId !== params.pageId) {
            return item;
          }
          const current = item.recipients[params.peerId];
          if (!current) {
            return item;
          }
          return {
            ...item,
            recipients: {
              ...item.recipients,
              [params.peerId]: {
                ...current,
                status: result.status,
                sentChunks: result.status === 'delivered' ? totalChunks : current.sentChunks,
                reason: result.reason,
              },
            },
          };
        })
      );
      return result.status === 'delivered';
    },
    []
  );

  const sendToRecipient = useCallback(
    (params: Parameters<typeof attemptTransfer>[0]) =>
      ledger.current.deliver(params.pageId, params.peerId, () => attemptTransfer(params)),
    [attemptTransfer]
  );

  const sendPage = useCallback(
    async (bytes: Uint8Array, mimeType: string, label: string) => {
      setTransferError(null);
      if (!isAllowedImageMimeType(mimeType)) {
        setTransferError('Only PNG, JPEG, and WebP images are supported.');
        return;
      }
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_PAGE_BYTES) {
        setTransferError('Image exceeds the 2 MiB pilot limit.');
        return;
      }

      const openPeerIds = Object.entries(channelOpenByPeer)
        .filter(([, isOpen]) => isOpen)
        .map(([peerId]) => peerId);

      if (openPeerIds.length === 0) {
        setTransferError('Wait for a peer DataChannel to connect before sending a page.');
        return;
      }

      const pageId = makeShortId('page');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: mimeType });
      const objectUrl = URL.createObjectURL(blob);
      objectUrlsRef.current.push(objectUrl);

      const { width, height } = await decodeImageDimensions(blob);
      const nextRevision = pageRevisionRef.current + 1;
      pageRevisionRef.current = nextRevision;

      const meta: SharedPageMeta = {
        roomEpoch,
        pageId,
        pageRevision: nextRevision,
        width,
        height,
        orientation: 0,
      };

      // Activate locally immediately so live shared ink starts right away.
      activateSharedPage({
        meta,
        objectUrl,
        bytes: copy,
        mimeType,
        label,
      });

      // Notify classmates of the new page revision on the durable ink channel.
      broadcastOnInkChannels({
        v: INK_PROTOCOL_VERSION,
        type: 'page-active',
        roomEpoch: meta.roomEpoch,
        pageId: meta.pageId,
        pageRevision: meta.pageRevision,
        width: meta.width,
        height: meta.height,
        orientation: meta.orientation,
      });

      const initialRecipients: Record<string, RecipientDeliveryState> = {};
      for (const peerId of openPeerIds) {
        initialRecipients[peerId] = {
          peerId,
          nickname: peersMapRef.current.get(peerId)?.nickname ?? 'Classmate',
          status: 'sending',
          sentChunks: 0,
          totalChunks: Math.ceil(bytes.byteLength / 16384),
        };
      }

      const record: OutboundTransferView = {
        pageId,
        label,
        mimeType,
        byteLength: bytes.byteLength,
        bytes,
        recipients: initialRecipients,
      };

      setOutboundTransfers((prev) => [record, ...prev]);

      await Promise.all(
        openPeerIds.map((peerId) =>
          sendToRecipient({ pageId, peerId, mimeType, bytes })
        )
      );
    },
    [activateSharedPage, broadcastOnInkChannels, channelOpenByPeer, roomEpoch, sendToRecipient]
  );

  const commitLocalStroke = useCallback(
    (stroke: InkStroke) => {
      const current = activeSharedPageRef.current;
      if (!current || !activePeerId || blindPinStoreRef.current.isPublicInkLocked()) {
        return;
      }
      const stamped: InkStroke = {
        ...stroke,
        authorPeerId: activePeerId,
      };
      const msg = {
        v: INK_PROTOCOL_VERSION,
        type: 'stroke-commit' as const,
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        stroke: stamped,
      };
      if (inkStoreRef.current.applyStrokeCommit(msg)) {
        syncInkStateFromStore();
        broadcastOnInkChannels(msg);
      }
    },
    [activePeerId, broadcastOnInkChannels, syncInkStateFromStore]
  );

  const undoLocalStroke = useCallback(
    (strokeId?: string) => {
      const current = activeSharedPageRef.current;
      if (!current || !activePeerId || blindPinStoreRef.current.isPublicInkLocked()) {
        return;
      }
      const targetId =
        strokeId ?? inkStoreRef.current.findLatestStrokeIdByAuthor(activePeerId);
      if (!targetId) {
        return;
      }
      const msg = {
        v: INK_PROTOCOL_VERSION,
        type: 'stroke-undo' as const,
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        strokeId: targetId,
        authorPeerId: activePeerId,
      };
      if (inkStoreRef.current.applyStrokeUndo(msg)) {
        syncInkStateFromStore();
        broadcastOnInkChannels(msg);
      }
    },
    [activePeerId, broadcastOnInkChannels, syncInkStateFromStore]
  );

  const sendLocalPointer = useCallback(
    (x: number, y: number) => {
      const current = activeSharedPageRef.current;
      if (!current || !activePeerId || blindPinStoreRef.current.isPublicInkLocked()) {
        return;
      }
      broadcastOnPointerChannels({
        v: INK_PROTOCOL_VERSION,
        type: 'pointer-move',
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        peerId: activePeerId,
        nickname: localNickname,
        x,
        y,
        color: '#ef4444',
        ts: Date.now(),
      });
    },
    [activePeerId, broadcastOnPointerChannels, localNickname]
  );

  const clearLocalPointer = useCallback(() => {
    const current = activeSharedPageRef.current;
    if (!current || !activePeerId) {
      return;
    }
    broadcastOnPointerChannels({
      v: INK_PROTOCOL_VERSION,
      type: 'pointer-clear',
      roomEpoch: current.meta.roomEpoch,
      pageId: current.meta.pageId,
      pageRevision: current.meta.pageRevision,
      peerId: activePeerId,
    });
  }, [activePeerId, broadcastOnPointerChannels]);

  const relayCompanionStroke = useCallback(
    (msg: CompanionStrokeCommitMessage, expectedPairGen: number): boolean => {
      const current = activeSharedPageRef.current;
      if (!current || !activePeerId || blindPinStoreRef.current.isPublicInkLocked()) {
        return false;
      }
      const stamped = validateAndStampCompanionStroke(
        msg,
        expectedPairGen,
        activePeerId,
        current.meta
      );
      if (!stamped) {
        return false;
      }
      if (inkStoreRef.current.applyStrokeCommit(stamped)) {
        syncInkStateFromStore();
        broadcastOnInkChannels(stamped);
        return true;
      }
      return false;
    },
    [activePeerId, broadcastOnInkChannels, syncInkStateFromStore]
  );

  const relayCompanionUndo = useCallback(
    (msg: CompanionStrokeUndoMessage, expectedPairGen: number): boolean => {
      const current = activeSharedPageRef.current;
      if (!current || !activePeerId || blindPinStoreRef.current.isPublicInkLocked()) {
        return false;
      }
      if (
        msg.pairGen !== expectedPairGen ||
        msg.roomEpoch !== current.meta.roomEpoch ||
        msg.pageId !== current.meta.pageId ||
        msg.pageRevision !== current.meta.pageRevision
      ) {
        return false;
      }
      const undoMsg = {
        v: INK_PROTOCOL_VERSION,
        type: 'stroke-undo' as const,
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        strokeId: msg.strokeId,
        authorPeerId: activePeerId,
      };
      if (inkStoreRef.current.applyStrokeUndo(undoMsg)) {
        syncInkStateFromStore();
        broadcastOnInkChannels(undoMsg);
        return true;
      }
      return false;
    },
    [activePeerId, broadcastOnInkChannels, syncInkStateFromStore]
  );

  const relayCompanionPointer = useCallback(
    (msg: CompanionPointerMessage, expectedPairGen: number): boolean => {
      const current = activeSharedPageRef.current;
      if (!current || !activePeerId || blindPinStoreRef.current.isPublicInkLocked()) {
        return false;
      }
      if (
        msg.pairGen !== expectedPairGen ||
        msg.roomEpoch !== current.meta.roomEpoch ||
        msg.pageId !== current.meta.pageId ||
        msg.pageRevision !== current.meta.pageRevision
      ) {
        return false;
      }
      broadcastOnPointerChannels({
        v: INK_PROTOCOL_VERSION,
        type: 'pointer-move',
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        peerId: activePeerId,
        nickname: localNickname,
        x: msg.x,
        y: msg.y,
        color: msg.color,
        ts: Date.now(),
      });
      return true;
    },
    [activePeerId, broadcastOnPointerChannels, localNickname]
  );

  // Phase 4C Blind Pin actions (strictly over `study-ink` DataChannel, zero signaling traffic).
  const startBlindRound = useCallback(() => {
    const current = activeSharedPageRef.current;
    if (!current || !activePeerId || !isHost) {
      return;
    }
    const participants = Array.from(peersMapRef.current.keys());
    if (!participants.includes(activePeerId)) {
      participants.unshift(activePeerId);
    }
    const msg = {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-round-start' as const,
      roomEpoch: current.meta.roomEpoch,
      pageId: current.meta.pageId,
      pageRevision: current.meta.pageRevision,
      roundId: makeShortId('rnd'),
      hostPeerId: activePeerId,
      participants,
    };
    if (blindPinStoreRef.current.applyRoundStart(msg, activePeerId)) {
      syncBlindStateFromStore();
      broadcastOnInkChannels(msg);
    }
  }, [activePeerId, broadcastOnInkChannels, isHost, syncBlindStateFromStore]);

  const updateBlindLocalDraft = useCallback(
    (patch: Partial<Omit<LocalBlindPinDraft, 'lockedStatus'>>) => {
      blindPinStoreRef.current.updateLocalDraft(patch);
      syncBlindStateFromStore();
    },
    [syncBlindStateFromStore]
  );

  const lockBlindStatus = useCallback(
    (status: 'ready' | 'pass') => {
      if (!activePeerId) {
        return;
      }
      const statusMsg = blindPinStoreRef.current.lockLocalStatus(activePeerId, status);
      if (statusMsg) {
        syncBlindStateFromStore();
        broadcastOnInkChannels(statusMsg);
      }
    },
    [activePeerId, broadcastOnInkChannels, syncBlindStateFromStore]
  );

  const revealBlindRound = useCallback(
    (allowMissing: boolean) => {
      const current = activeSharedPageRef.current;
      const round = blindPinStoreRef.current.getRound();
      if (!current || !activePeerId || !isHost || !round || round.phase !== 'collecting') {
        return;
      }
      const pending = blindPinStoreRef.current.getPendingOrDisconnectedPeers();
      if (pending.length > 0 && !allowMissing) {
        return;
      }
      const revealMsg = {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-reveal' as const,
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        roundId: round.roundId,
        hostPeerId: activePeerId,
        missingPeerIds: pending,
      };
      if (blindPinStoreRef.current.applyReveal(revealMsg, activePeerId)) {
        broadcastOnInkChannels(revealMsg);
        const answerMsg = blindPinStoreRef.current.buildLocalAnswerMessage(activePeerId);
        if (answerMsg) {
          broadcastOnInkChannels(answerMsg);
        }
        syncBlindStateFromStore();
      }
    },
    [activePeerId, broadcastOnInkChannels, isHost, syncBlindStateFromStore]
  );

  const endBlindRound = useCallback(() => {
    const current = activeSharedPageRef.current;
    const round = blindPinStoreRef.current.getRound();
    if (!current || !activePeerId || !isHost || !round) {
      return;
    }
    const endMsg = {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-round-end' as const,
      roomEpoch: current.meta.roomEpoch,
      pageId: current.meta.pageId,
      pageRevision: current.meta.pageRevision,
      roundId: round.roundId,
      hostPeerId: activePeerId,
    };
    if (blindPinStoreRef.current.applyRoundEnd(endMsg, activePeerId)) {
      syncBlindStateFromStore();
      broadcastOnInkChannels(endMsg);
    }
  }, [activePeerId, broadcastOnInkChannels, isHost, syncBlindStateFromStore]);

  const updatePageSummary = useCallback(
    (next: PageCorrectionSummary) => {
      const current = activeSharedPageRef.current;
      if (!current) {
        return;
      }
      const msg = {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-summary-update' as const,
        roomEpoch: current.meta.roomEpoch,
        pageId: current.meta.pageId,
        pageRevision: current.meta.pageRevision,
        summary: next,
      };
      if (blindPinStoreRef.current.applySummaryUpdate(msg)) {
        syncBlindStateFromStore();
        broadcastOnInkChannels(msg);
      }
    },
    [broadcastOnInkChannels, syncBlindStateFromStore]
  );

  const retryTransfer = useCallback(
    async (pageId: string, peerId: string) => {
      setTransferError(null);
      const record = outboundTransfers.find((item) => item.pageId === pageId);
      if (record?.recipients[peerId]?.status !== 'failed') {
        return;
      }
      await sendToRecipient({
        pageId: record.pageId,
        peerId,
        mimeType: record.mimeType,
        bytes: record.bytes,
      });
    },
    [outboundTransfers, sendToRecipient]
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
  const isInkLocked = blindRound !== null && blindRound.phase === 'collecting';

  return {
    isMuted,
    micGranted,
    micError,
    overallRtcState,
    peerStates,
    hasOpenDataChannel,
    remoteStreams,
    routes,
    relayNotices,
    handleTurnMessage,
    retryDirect,
    roomLocal,
    outboundTransfers,
    receivedPages,
    transferError,
    activeSharedPage,
    inkStrokes,
    remotePointers,
    blindRound,
    blindLocalDraft,
    isInkLocked,
    pageSummary,
    handleIncomingSignal,
    toggleMic,
    sendPage,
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
