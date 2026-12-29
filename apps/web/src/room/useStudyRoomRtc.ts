import { useCallback, useEffect, useRef, useState } from 'react';
import type { PeerInfo, ServerSignalingMessage } from '@platform-lounge/protocol';
import {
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

export interface UseStudyRoomRtcOptions {
  readonly activePeerId: string | null;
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

export function useStudyRoomRtc({
  activePeerId,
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
  const [audioBlocked, setAudioBlocked] = useState(false);

  const [outboundTransfers, setOutboundTransfers] = useState<readonly OutboundTransferView[]>([]);
  const [receivedPages, setReceivedPages] = useState<readonly ReceivedPageView[]>([]);
  const [transferError, setTransferError] = useState<string | null>(null);

  const peersMapRef = useRef<Map<string, PeerInfo>>(new Map());
  const connectionsRef = useRef<Map<string, StudyPeerConnection>>(new Map());
  const transfersRef = useRef<Map<string, PageTransferSession>>(new Map());
  const localAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const isMutedRef = useRef(true);
  const objectUrlsRef = useRef<string[]>([]);
  const prevSigStateRef = useRef<ConnectionState>(signalingConnectionState);

  useEffect(() => {
    const nextMap = new Map<string, PeerInfo>();
    for (const peer of peers) {
      nextMap.set(peer.peerId, peer);
    }
    peersMapRef.current = nextMap;
  }, [peers]);

  const attachTransferSession = useCallback((remotePeerId: string, channel: RTCDataChannel) => {
    transfersRef.current.get(remotePeerId)?.destroy();

    const syncOpen = () => {
      setChannelOpenByPeer((prev) => ({
        ...prev,
        [remotePeerId]: channel.readyState === 'open',
      }));
    };

    const session = new PageTransferSession({
      channel,
      onPageReceived: (page: ReceivedPage) => {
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
      },
      onReceiveError: (_transferId, reason) => {
        setTransferError(`Incoming page rejected (${reason}). Sender can retry.`);
      },
    });

    transfersRef.current.set(remotePeerId, session);
    channel.addEventListener('open', syncOpen);
    channel.addEventListener('close', syncOpen);
    syncOpen();
  }, []);

  const ensurePeerConnection = useCallback(
    (remotePeerId: string): StudyPeerConnection | null => {
      if (!activePeerId || remotePeerId === activePeerId) {
        return null;
      }
      const existing = connectionsRef.current.get(remotePeerId);
      if (existing) {
        return existing;
      }

      const pc = new StudyPeerConnection({
        localPeerId: activePeerId,
        remotePeerId,
        initialMuted: isMutedRef.current,
        callbacks: {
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
        },
      });

      connectionsRef.current.set(remotePeerId, pc);
      setPeerStates((prev) => ({ ...prev, [remotePeerId]: pc.getState() }));

      if (localAudioTrackRef.current) {
        void pc.setLocalAudioTrack(localAudioTrackRef.current);
      }

      return pc;
    },
    [activePeerId, attachTransferSession, clientRef]
  );

  // Sync peer connections with active roster (Phase 2: 2-student scope, 1 PC per remote peer).
  useEffect(() => {
    if (!activePeerId) {
      for (const session of transfersRef.current.values()) {
        session.destroy();
      }
      transfersRef.current.clear();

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
      setAudioBlocked(false);
      setOutboundTransfers([]);
      setReceivedPages([]);
      setTransferError(null);
      return;
    }

    const remoteIds = new Set(
      peers.filter((p) => p.peerId !== activePeerId).map((p) => p.peerId)
    );

    // Close connections for peers who left the room.
    for (const [peerId, pc] of connectionsRef.current.entries()) {
      if (!remoteIds.has(peerId)) {
        transfersRef.current.get(peerId)?.destroy();
        transfersRef.current.delete(peerId);
        pc.close();
        connectionsRef.current.delete(peerId);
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
  }, [activePeerId, peers, ensurePeerConnection]);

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
        if (pc.getState() !== 'connected') {
          void pc.restartIce();
        }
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

  const sendToRecipient = useCallback(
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
        return;
      }

      const result = await session.sendPage({
        transferId,
        pageId: params.pageId,
        mimeType: params.mimeType,
        bytes: params.bytes,
      });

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
    },
    []
  );

  const sendPage = useCallback(
    async (bytes: Uint8Array, mimeType: string, label: string) => {
      setTransferError(null);
      if (!isAllowedImageMimeType(mimeType)) {
        setTransferError('Only PNG, JPEG, and WebP images are supported.');
        return;
      }
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_PAGE_BYTES) {
        setTransferError('Image exceeds the 2 MiB Phase 2 pilot limit.');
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
    [channelOpenByPeer, sendToRecipient]
  );

  const retryTransfer = useCallback(
    async (pageId: string, peerId: string) => {
      setTransferError(null);
      const record = outboundTransfers.find((item) => item.pageId === pageId);
      if (!record) {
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
      : stateValues.includes('connected')
        ? 'connected'
        : stateValues.includes('reconnecting')
          ? 'reconnecting'
          : stateValues.includes('connecting')
            ? 'connecting'
            : stateValues.includes('failed')
              ? 'failed'
              : 'disconnected';

  const hasOpenDataChannel = Object.values(channelOpenByPeer).some(Boolean);

  return {
    isMuted,
    micGranted,
    micError,
    overallRtcState,
    peerStates,
    hasOpenDataChannel,
    remoteStreams,
    audioBlocked,
    setAudioBlocked,
    outboundTransfers,
    receivedPages,
    transferError,
    handleIncomingSignal,
    toggleMic,
    sendPage,
    retryTransfer,
  };
}
