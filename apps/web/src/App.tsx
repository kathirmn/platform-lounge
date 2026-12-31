import { Archive, BookOpen, Clapperboard, Video } from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { InkTool } from '@platform-lounge/ink';
import {
  isValidRoomCode,
  parseInviteUrl,
  scrubInviteFragment,
  type InviteErrorReason,
  type ParsedInvite,
  type PeerInfo,
  type PeerRole,
  type RoomMode,
  type ServerKnockRequestMessage,
} from '@platform-lounge/protocol';
import { CompanionPeerConnection } from '@platform-lounge/rtc';
import { useAudioActivity } from './audio/useAudioActivity';
import { InAppBrowserBanner } from './components/InAppBrowserBanner';
import { EMPTY_DRAFTS, dropUnreviewedPhoneDrafts, type DraftState } from './deck/draftTray';
import { copyTextWithFallback } from './lib/clipboard';
import { detectInAppBrowser } from './lib/inAppBrowser';
import {
  clearSession,
  draftKey,
  loadDrafts,
  loadSession,
  purgeExpiredDrafts,
  saveDrafts,
  saveSession,
  type StoredSession,
} from './lib/resume';
import { ModeIcon, Profile } from './profile/Profile';
import { identity } from './profile/settings';
import { useInstallPrompt } from './pwa/useInstallPrompt';
import type { ActiveCompanionHandle } from './room/OwnerCompanionPanel';
import { pilotReport } from './room/pilot';
import { useRoomShortcuts } from './room/useRoomShortcuts';
import { useStudyRoomRtc } from './room/useStudyRoomRtc';
import { useStudyScreenShare } from './room/useStudyScreenShare';
import { MediaRuntime } from './shell/MediaRuntime';
import { RoomOverlayHost } from './shell/RoomOverlayHost';
import { createInitialRoomUiState, roomUiReducer } from './shell/roomUiReducer';
import { SharedStudio } from './shell/SharedStudio';
import {
  ApiError,
  SignalingClient,
  createRoom,
  exchangeInvite,
  knockRoom,
  requestReconnectTicket,
  pollKnockStatus,
  type ConnectionState,
} from './signaling/client';
import { useTheme } from './theme/useTheme';
import { getStudyVault } from './vault/db';
import type { VaultDeckRecord } from './vault/types';
import { VaultSection } from './vault/VaultSection';

const CompanionView = lazy(() =>
  import('./companion/CompanionView').then((m) => ({ default: m.CompanionView }))
);
const VideoCallWorkspace = lazy(() =>
  import('./call/VideoCallWorkspace').then((m) => ({ default: m.VideoCallWorkspace }))
);
const VaultDeckViewer = lazy(() =>
  import('./vault/VaultDeckViewer').then((m) => ({ default: m.VaultDeckViewer }))
);

interface AppProps {
  /** Optional User-Agent override for deterministic unit testing. */
  readonly userAgentOverride?: string;
}

type CopyStatus = 'idle' | 'copied' | 'denied';

function forgetSession(session: { roomCode: string; peerId: string }): void {
  clearSession();
  saveDrafts(draftKey(session), 0, EMPTY_DRAFTS);
}

/** A stored session applies only to its own room URL without an invite fragment. */
function findResumable(): StoredSession | null {
  const match = /^\/room\/([A-Za-z0-9]{4,16})\/?$/.exec(window.location.pathname);
  return match && !window.location.hash ? loadSession(match[1]!.toUpperCase()) : null;
}

interface ActiveRoomSession {
  readonly roomCode: string;
  readonly peerId: string;
  readonly role: PeerRole;
  readonly nickname: string;
  /** Kept in memory only for reconnect and companion pairing; never logged or put in URLs. */
  readonly sessionToken: string;
  /** Kept in memory only for the host to copy/share; never placed in query params or logs. */
  readonly inviteUrl: string | null;
  readonly expiresAt: number;
}

function getRouteLocation() {
  return {
    href: window.location.href,
    origin: window.location.origin,
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  };
}

function getInviteErrorCopy(reason: InviteErrorReason): { title: string; detail: string } {
  switch (reason) {
    case 'secret_in_query':
      return {
        title: 'Invite link placed a secret in the query string',
        detail:
          'For your privacy, invite secrets are only allowed after the # fragment so browsers never send them to servers or logs. Ask the host for a valid link.',
      };
    case 'secret_in_path':
      return {
        title: 'Invite link has an unexpected path format',
        detail:
          'Invite links must use /room/<CODE>#<secret> with the secret strictly in the # fragment.',
      };
    case 'missing_fragment':
      return {
        title: 'Invite link is missing its room secret',
        detail:
          'The room code alone cannot authorize a join. Ask the host to copy the full invite link including the # fragment.',
      };
    case 'invalid_fragment':
      return {
        title: 'Invite secret format is invalid',
        detail:
          'This link appears truncated or malformed. Ask the host to share the link again.',
      };
    case 'invalid_room_code':
    default:
      return {
        title: 'Room code is not valid',
        detail:
          'Check that the invite link was copied completely, or return to the start screen.',
      };
  }
}

function friendlyApiError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'room_not_found':
      case 'room_expired':
      case 'room_not_found_or_expired':
        return 'This room was not found or has expired. Ask the host for a new invite.';
      case 'invalid_invite':
        return 'The invite secret was not accepted for this room. Ask the host to share the link again.';
      case 'room_locked':
        return 'This room is currently locked by the host. Ask the host to unlock the room before joining.';
      case 'room_full':
        return 'This room already has 4 participants.';
      case 'rate_limited':
        return 'Too many join requests right now. Wait a moment and try again.';
      default:
        return 'Could not connect to room signaling right now. Please try again.';
    }
  }
  return 'Network error while connecting to room signaling. Please try again.';
}

export function App({ userAgentOverride }: AppProps) {
  const [resumable, setResumable] = useState<StoredSession | null>(findResumable);
  const [resumeFailed, setResumeFailed] = useState(false);
  const [resumeAttempt, setResumeAttempt] = useState(0);
  const [locationState, setLocationState] = useState(getRouteLocation);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [codeCopyStatus, setCodeCopyStatus] = useState<CopyStatus>('idle');
  const [policy, setPolicy] = useState<'auto' | 'direct-only'>('auto');
  const [copyReportStatus, setCopyReportStatus] = useState('');

  // Profile & offline vault state.
  const [profileName, setProfileName] = useState(() => identity());
  const [vaultCount, setVaultCount] = useState(0);
  const [vaultVersion, setVaultVersion] = useState(0);
  const [openVaultDeck, setOpenVaultDeck] = useState<VaultDeckRecord | null>(null);

  // Entry & join form state.
  const [guestNickname, setGuestNickname] = useState(profileName);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinCodeError, setJoinCodeError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'create' | 'join' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Active room session & signaling state (kept strictly in memory).
  const [activeSession, setActiveSession] = useState<ActiveRoomSession | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [mode, setMode] = useState<RoomMode>('study');
  const [previewMode, setPreviewMode] = useState<RoomMode>();
  const [previewLimited, setPreviewLimited] = useState(false);
  const [presenter, setPresenter] = useState<string | null>(null);
  const [peers, setPeers] = useState<readonly PeerInfo[]>([]);
  const [roomLocked, setRoomLocked] = useState(false);
  const [signalingError, setSignalingError] = useState<string | null>(null);
  const [kickedNotice, setKickedNotice] = useState<string | null>(null);

  const [uiState, dispatchUi] = useReducer(roomUiReducer, undefined, () =>
    createInitialRoomUiState()
  );

  // Audio playback & per-peer local mix state.
  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>({});
  const [peerLocalMuted, setPeerLocalMuted] = useState<Record<string, boolean>>({});
  const [voiceMasterVolume, setVoiceMasterVolume] = useState(1);
  const [autoplayBlockedPeers, setAutoplayBlockedPeers] = useState<Record<string, boolean>>({});
  const [unlockAudioSignal, setUnlockAudioSignal] = useState(0);

  // Knock waiting-room state.
  const [pendingGuestKnock, setPendingGuestKnock] = useState<{
    readonly roomCode: string;
    readonly knockId: string;
    readonly knockToken: string;
    readonly displayName: string;
    readonly expiresAt: number;
  } | null>(null);
  const [knockOutcome, setKnockOutcome] = useState<string | null>(null);
  const [pendingHostKnocks, setPendingHostKnocks] = useState<readonly ServerKnockRequestMessage[]>([]);

  // Companion & draft state.
  const clientRef = useRef<SignalingClient | null>(null);
  const companionPcRef = useRef<CompanionPeerConnection | null>(null);
  const companionPeerIdRef = useRef<string | null>(null);
  const [activeCompanion, setActiveCompanion] = useState<ActiveCompanionHandle | null>(null);
  const [drafts, setDrafts] = useState<DraftState>(EMPTY_DRAFTS);
  const incomingSignalRef = useRef<
    ((msg: Extract<import('@platform-lounge/protocol').ServerSignalingMessage, { type: 'offer' | 'answer' | 'ice' }>) => void) | null
  >(null);

  const claim = useCallback(
    (active: boolean) => clientRef.current?.setRoomState({ type: 'stage-set', active }) ?? false,
    []
  );

  const rtc = useStudyRoomRtc({
    roomMode: mode,
    roomCode: activeSession?.roomCode ?? null,
    activePeerId: activeSession?.peerId ?? null,
    isHost: activeSession?.role === 'host',
    localNickname: activeSession?.nickname ?? 'Student',
    peers,
    signalingConnectionState: connectionState,
    companionRoute: activeCompanion
      ? activeCompanion.rtcState === 'connected'
        ? activeCompanion.route
        : 'unverified'
      : null,
    clientRef,
  });

  const { preference: themePreference, setTheme } = useTheme();
  const [canvasTool, setCanvasTool] = useState<InkTool>('pen');
  const { canInstall, promptInstall, dismissInstall } = useInstallPrompt();

  const effectivePeerVolumes = useMemo(() => {
    const scaled: Record<string, number> = {};
    for (const peer of peers) {
      if (peer.peerId === activeSession?.peerId) continue;
      const base = peerVolumes[peer.peerId] ?? 1;
      scaled[peer.peerId] = Math.max(0, Math.min(1, Number((base * voiceMasterVolume).toFixed(3))));
    }
    return scaled;
  }, [activeSession?.peerId, peerVolumes, peers, voiceMasterVolume]);

  const handlePeerVolumeChange = useCallback((peerId: string, volume: number) => {
    setPeerVolumes((prev) => ({ ...prev, [peerId]: volume }));
    if (volume > 0) {
      setPeerLocalMuted((prev) => (prev[peerId] ? { ...prev, [peerId]: false } : prev));
    }
  }, []);

  const handlePeerLocalMuteToggle = useCallback((peerId: string) => {
    setPeerLocalMuted((prev) => ({ ...prev, [peerId]: !prev[peerId] }));
  }, []);

  const handleAutoplayBlocked = useCallback((peerId: string, blocked: boolean) => {
    setAutoplayBlockedPeers((prev) => {
      if (Boolean(prev[peerId]) === blocked) return prev;
      return { ...prev, [peerId]: blocked };
    });
  }, []);

  const autoplayBlocked = useMemo(
    () => Object.values(autoplayBlockedPeers).some(Boolean),
    [autoplayBlockedPeers]
  );

  const {
    handleTurnMessage,
    stopLiveDesk,
    stopFaceCamera,
    releaseSession,
    deck: rtcDeck,
    viewedPageId: rtcViewedPageId,
    selectPage: rtcSelectPage,
    toggleMic: rtcToggleMic,
    setPushToTalk: rtcSetPushToTalk,
    toggleRaiseHand: rtcToggleRaiseHand,
    undoLocalStroke: rtcUndoLocalStroke,
  } = rtc;

  const phoneLiveRef = useRef(false);
  phoneLiveRef.current = rtc.liveDesk?.source === 'phone';

  // Consent rule: a camera enabled only for Hangout or Call does not grant consent for Study.
  const cameraStartedModeRef = useRef<RoomMode | null>(null);
  const prevModeRef = useRef<RoomMode>(mode);
  useEffect(() => {
    if (!rtc.faceCameraActive) {
      cameraStartedModeRef.current = null;
    } else if (cameraStartedModeRef.current === null) {
      cameraStartedModeRef.current = mode;
    }
  }, [mode, rtc.faceCameraActive]);

  useEffect(() => {
    if (prevModeRef.current !== mode) {
      dispatchUi({ type: 'mode-changed', mode });
      if (mode === 'study' && (prevModeRef.current === 'call' || cameraStartedModeRef.current !== 'study')) {
        stopFaceCamera();
      }
      prevModeRef.current = mode;
    }
  }, [mode, stopFaceCamera]);

  const forceCompanionTorchOff = useCallback(() => {
    const ch = activeCompanion?.controlChannel;
    if (!ch || ch.readyState !== 'open' || !activeCompanion) return;
    try {
      ch.send(
        JSON.stringify({
          v: 1,
          type: 'command',
          reqId: `torch_off_${Date.now()}`,
          pairGen: activeCompanion.pairGen,
          action: 'setTorch',
          enabled: false,
        })
      );
    } catch {
      // Ignore send failure on closing companion control channel.
    }
  }, [activeCompanion]);

  const studyScreen = useStudyScreenShare({
    activePeerId: activeSession?.peerId ?? null,
    presenter,
    links: rtc.links,
    peerStates: rtc.peerStates,
    connected: connectionState === 'connected',
    isStudyMode: mode === 'study',
    liveDeskActive: Boolean(rtc.liveDesk || rtc.remoteLiveDesk),
    onBeforeStartScreenShare: () => {
      if (rtc.liveDesk) {
        stopLiveDesk('Live desk stopped because screen sharing started.');
      }
      forceCompanionTorchOff();
    },
    claim,
  });

  const speakingByPeer = useAudioActivity({
    enabled: Boolean(activeSession),
    localPeerId: activeSession?.peerId ?? null,
    localStream: rtc.localAudioStream,
    localMuted: rtc.isMuted && !rtc.pushToTalkActive,
    remoteStreams: rtc.remoteStreams,
  });

  const stepDeckPage = useCallback(
    (delta: -1 | 1) => {
      if (rtcDeck.length < 2) return;
      const idx = Math.max(
        0,
        rtcDeck.findIndex((page) => page.pageId === rtcViewedPageId)
      );
      const next = rtcDeck[idx + delta];
      if (next) {
        rtcSelectPage(next.pageId);
      }
    },
    [rtcDeck, rtcSelectPage, rtcViewedPageId]
  );

  useRoomShortcuts({
    enabled: Boolean(activeSession),
    isStudyMode: mode === 'study',
    isInkLocked: rtc.isInkLocked,
    isMuted: rtc.isMuted,
    micGranted: rtc.micGranted,
    onToggleMic: () => {
      void rtcToggleMic();
    },
    onPushToTalkChange: rtcSetPushToTalk,
    onToggleRaiseHand: rtcToggleRaiseHand,
    onSelectTool: setCanvasTool,
    onUndo: () => {
      rtcUndoLocalStroke();
    },
    onStepPage: stepDeckPage,
  });

  const vaultForbiddenTokens = useMemo(() => {
    if (!activeSession) return [];
    const tokens = [
      activeSession.roomCode,
      activeSession.nickname,
      activeSession.sessionToken,
      ...peers.map((peer) => peer.nickname),
    ];
    const hashPart = activeSession.inviteUrl?.split('#')[1];
    if (hashPart) tokens.push(hashPart);
    return tokens;
  }, [activeSession, peers]);

  useEffect(() => {
    incomingSignalRef.current = rtc.handleIncomingSignal;
  }, [rtc.handleIncomingSignal]);

  const closeCompanionLink = useCallback(() => {
    if (phoneLiveRef.current) stopLiveDesk('Live desk stopped because the phone is no longer paired.');
    companionPcRef.current?.close();
    companionPcRef.current = null;
    companionPeerIdRef.current = null;
    setActiveCompanion(null);
  }, [stopLiveDesk]);

  const syncLocation = useCallback(() => {
    setLocationState(getRouteLocation());
    setCopyStatus('idle');
  }, []);

  useEffect(() => {
    window.addEventListener('popstate', syncLocation);
    window.addEventListener('hashchange', syncLocation);
    return () => {
      window.removeEventListener('popstate', syncLocation);
      window.removeEventListener('hashchange', syncLocation);
    };
  }, [syncLocation]);

  // Clean up WebSocket & companion PC on unmount.
  useEffect(() => {
    return () => {
      companionPcRef.current?.close();
      companionPcRef.current = null;
      clientRef.current?.leave();
      clientRef.current = null;
    };
  }, []);

  const userAgent = userAgentOverride ?? navigator.userAgent;
  const inAppDetection = useMemo(() => detectInAppBrowser(userAgent), [userAgent]);

  const isPairPath = locationState.pathname.startsWith('/pair');
  const isRoomPath = locationState.pathname.startsWith('/room');
  const parsedInvite: ParsedInvite | null = useMemo(() => {
    if (!isRoomPath) {
      return null;
    }
    return parseInviteUrl(locationState.href, locationState.origin);
  }, [isRoomPath, locationState.href, locationState.origin]);

  // Lock document scroll for bounded 100dvh scenes (active room, Companion, Vault Viewer).
  const isViewportLocked = Boolean(activeSession || isPairPath || openVaultDeck);
  useEffect(() => {
    document.body.classList.toggle('room-viewport-locked', isViewportLocked);
    document.documentElement.classList.toggle('room-viewport-locked', isViewportLocked);
    return () => {
      document.body.classList.remove('room-viewport-locked');
      document.documentElement.classList.remove('room-viewport-locked');
    };
  }, [isViewportLocked]);

  // Dynamic browser <title> per route/mode (no stale Phase 0 title).
  useEffect(() => {
    if (openVaultDeck) {
      document.title = `${openVaultDeck.title} — Offline Vault — Platform Lounge`;
    } else if (isPairPath) {
      document.title = 'Phone Camera — Platform Lounge';
    } else if (activeSession) {
      const label =
        mode === 'call' ? 'PrivateTime' : mode === 'hangout' ? 'Hangout' : 'StudyLounge';
      document.title = `${label} · ${activeSession.roomCode} — Platform Lounge`;
    } else if (pendingGuestKnock) {
      document.title = `Waiting to join ${pendingGuestKnock.roomCode} — Platform Lounge`;
    } else if (parsedInvite?.ok) {
      document.title = `Join ${parsedInvite.roomCode} — Platform Lounge`;
    } else if (isRoomPath) {
      document.title = 'Invite Check — Platform Lounge';
    } else {
      document.title = 'Platform Lounge';
    }
  }, [activeSession, isPairPath, isRoomPath, mode, openVaultDeck, parsedInvite, pendingGuestKnock]);

  useEffect(() => {
    setPreviewMode(undefined);
    const code = pendingGuestKnock?.roomCode ?? (parsedInvite?.ok ? parsedInvite.roomCode : null);
    if (!code) return;
    const abort = new AbortController();
    void fetch(`/api/rooms/${code}/mode`, { signal: abort.signal })
      .then((r) => {
        if (!abort.signal.aborted) setPreviewLimited(r.status === 429);
        return r.json();
      })
      .then(({ mode: fetchedMode }) => {
        if (
          !abort.signal.aborted &&
          (fetchedMode === 'study' || fetchedMode === 'hangout' || fetchedMode === 'call')
        ) {
          setPreviewMode(fetchedMode);
        }
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [parsedInvite, pendingGuestKnock]);

  const navigateTo = useCallback(
    (nextUrl: string) => {
      window.history.pushState(null, '', nextUrl);
      syncLocation();
    },
    [syncLocation]
  );

  const startSignalingSession = useCallback(
    (params: {
      roomCode: string;
      peerId: string;
      role: PeerRole;
      nickname: string;
      wsTicket: string;
      sessionToken: string;
      expiresAt: number;
      inviteUrl: string | null;
    }) => {
      closeCompanionLink();
      clientRef.current?.leave();
      setSignalingError(null);
      setPeers([]);
      setAutoplayBlockedPeers({});
      dispatchUi({ type: 'reset' });

      saveSession({
        roomCode: params.roomCode,
        peerId: params.peerId,
        role: params.role,
        nickname: params.nickname,
        sessionToken: params.sessionToken,
        inviteUrl: params.inviteUrl,
        expiresAt: params.expiresAt,
      });
      setActiveSession({
        roomCode: params.roomCode,
        peerId: params.peerId,
        role: params.role,
        nickname: params.nickname,
        sessionToken: params.sessionToken,
        inviteUrl: params.inviteUrl,
        expiresAt: params.expiresAt,
      });

      const client = new SignalingClient({
        roomCode: params.roomCode,
        sessionToken: params.sessionToken,
        callbacks: {
          onConnectionStateChange: (nextState) => {
            setConnectionState(nextState);
            if (nextState === 'reconnecting') {
              setPeers([]);
              closeCompanionLink();
            }
          },
          onAuthenticated: () => {
            setSignalingError(null);
          },
          onPolicy: setPolicy,
          onPresence: (nextPeers, nextMode, stage, locked) => {
            if (nextMode !== 'study') stopLiveDesk();
            setMode(nextMode);
            setPresenter(stage);
            setRoomLocked(locked);
            setPeers(nextPeers);
          },
          onKicked: () => {
            forgetSession(params);
            releaseSession();
            closeCompanionLink();
            setDrafts(EMPTY_DRAFTS);
            clientRef.current = null;
            setMode('study');
            setPresenter(null);
            setRoomLocked(false);
            setPendingHostKnocks([]);
            setActiveSession(null);
            setPeers([]);
            setSignalingError(null);
            setConnectionState('disconnected');
            setKickedNotice('You were removed from the room by the host.');
            navigateTo('/');
          },
          onKnockRequest: (req) => {
            setPendingHostKnocks((prev) =>
              prev.some((k) => k.knockId === req.knockId) ? prev : [...prev, req]
            );
          },
          onKnockResolved: (res) => {
            setPendingHostKnocks((prev) => prev.filter((k) => k.knockId !== res.knockId));
          },
          onWakeAck: () => {
            // Wake probe telemetry is handled at the transport layer only.
          },
          onCompanionPaired: (info) => {
            if (companionPeerIdRef.current === info.companionPeerId && companionPcRef.current) {
              companionPcRef.current.retryDirect();
              return;
            }
            closeCompanionLink();
            companionPeerIdRef.current = info.companionPeerId;
            const cpc = new CompanionPeerConnection({
              side: 'owner',
              remotePeerId: info.companionPeerId,
              callbacks: {
                onTurnRequest: (to, reason) => client.sendTurnRequest(to, reason),
                onRelayNotice: (relayNotice) => {
                  setActiveCompanion((prev) =>
                    prev?.pairGen === info.pairGen ? { ...prev, relayNotice } : prev
                  );
                },
                onSignalOffer: (to, sdp) => client.sendOffer(to, sdp),
                onSignalAnswer: (to, sdp) => client.sendAnswer(to, sdp),
                onSignalIce: (to, candidate) => client.sendIce(to, candidate),
                onSample: ({ route }) => {
                  setActiveCompanion((prev) =>
                    prev?.pairGen === info.pairGen && prev.route !== route
                      ? { ...prev, route }
                      : prev
                  );
                },
                onDiagnostics: (diagnostics) => {
                  setActiveCompanion((prev) =>
                    prev?.pairGen === info.pairGen ? { ...prev, diagnostics } : prev
                  );
                },
                onStateChange: (nextState) => {
                  setActiveCompanion((prev) =>
                    prev && prev.pairGen === info.pairGen ? { ...prev, rtcState: nextState } : prev
                  );
                },
                onRemoteVideoStream: (stream) => {
                  setActiveCompanion((prev) =>
                    prev && prev.pairGen === info.pairGen ? { ...prev, remoteStream: stream } : prev
                  );
                },
                onControlChannel: (channel) => {
                  setActiveCompanion((prev) =>
                    prev && prev.pairGen === info.pairGen
                      ? { ...prev, controlChannel: channel }
                      : prev
                  );
                },
                onTransferChannel: (channel) => {
                  setActiveCompanion((prev) =>
                    prev && prev.pairGen === info.pairGen
                      ? { ...prev, transferChannel: channel }
                      : prev
                  );
                },
              },
            });
            companionPcRef.current = cpc;
            setActiveCompanion({
              companionPeerId: info.companionPeerId,
              pairGen: info.pairGen,
              rtcState: cpc.getState(),
              diagnostics: cpc.getDiagnostics(),
              route: 'unverified',
              relayNotice: null,
              retry: () => cpc.retryDirect(),
              remoteStream: null,
              controlChannel: cpc.getControlChannel(),
              transferChannel: cpc.getTransferChannel(),
            });
            void cpc.startOffer();
          },
          onCompanionRevoked: ({ reason }) => {
            closeCompanionLink();
            if (reason === 'revoked_by_user') setDrafts(dropUnreviewedPhoneDrafts);
          },
          onSignal: (signalMsg) => {
            if (companionPeerIdRef.current && signalMsg.from === companionPeerIdRef.current) {
              if (signalMsg.type === 'answer') {
                void companionPcRef.current?.handleRemoteAnswer(signalMsg.sdp);
              } else if (signalMsg.type === 'ice') {
                void companionPcRef.current?.handleRemoteIce(signalMsg.candidate);
              }
              return;
            }
            incomingSignalRef.current?.(signalMsg);
          },
          onTurn: (turnMsg) => {
            if (turnMsg.targetPeerId !== companionPeerIdRef.current) {
              handleTurnMessage(turnMsg);
            } else if (turnMsg.type === 'turn-credentials') {
              companionPcRef.current?.applyTurnCredentials(turnMsg);
            } else {
              companionPcRef.current?.denyTurn(turnMsg.message);
            }
          },
          onSuperseded: () => {
            setPeers([]);
            setSignalingError('This room is open in another tab. Reconnect here to use this tab instead.');
          },
          onError: (_code, message) => {
            setSignalingError(message);
          },
        },
      });

      clientRef.current = client;
      client.connect(params.wsTicket);
    },
    [closeCompanionLink, handleTurnMessage, navigateTo, releaseSession, stopLiveDesk]
  );

  const handleRevokeCompanion = useCallback(
    (pairGen: number) => {
      clientRef.current?.sendCompanionRevoke(pairGen);
      closeCompanionLink();
      setDrafts(dropUnreviewedPhoneDrafts);
    },
    [closeCompanionLink]
  );

  const handleStartRoom = useCallback(
    async (targetMode: RoomMode = 'study') => {
      setBusyAction('create');
      setActionError(null);
      setKickedNotice(null);
      setRoomLocked(false);
      setCopyStatus('idle');
      try {
        const displayName = profileName.trim() || 'Host';
        const created = await createRoom(displayName, targetMode);
        setMode(created.mode ?? targetMode);
        const inviteUrl = `${window.location.origin}/room/${created.roomCode}#${created.inviteSecret}`;

        window.history.pushState(null, '', `/room/${created.roomCode}`);
        syncLocation();

        startSignalingSession({
          roomCode: created.roomCode,
          peerId: created.peerId,
          role: created.role,
          nickname: created.nickname,
          wsTicket: created.wsTicket,
          sessionToken: created.sessionToken,
          expiresAt: created.expiresAt,
          inviteUrl,
        });
      } catch (err) {
        setActionError(friendlyApiError(err));
      } finally {
        setBusyAction(null);
      }
    },
    [profileName, startSignalingSession, syncLocation]
  );

  const handleJoinRoom = useCallback(async () => {
    if (!parsedInvite?.ok) {
      return;
    }
    const trimmedName = guestNickname.trim();
    if (!trimmedName) {
      setActionError('Enter a display name before joining.');
      return;
    }

    setBusyAction('join');
    setActionError(null);
    setKickedNotice(null);
    setRoomLocked(false);
    setCopyStatus('idle');
    try {
      const session = await exchangeInvite(
        parsedInvite.roomCode,
        parsedInvite.fragmentSecret,
        trimmedName
      );

      setMode(session.mode ?? 'study');
      scrubInviteFragment();
      syncLocation();

      startSignalingSession({
        roomCode: session.roomCode,
        peerId: session.peerId,
        role: session.role,
        nickname: session.nickname,
        wsTicket: session.wsTicket,
        sessionToken: session.sessionToken,
        expiresAt: session.expiresAt,
        inviteUrl: null,
      });
    } catch (err) {
      setActionError(friendlyApiError(err));
    } finally {
      setBusyAction(null);
    }
  }, [guestNickname, parsedInvite, startSignalingSession, syncLocation]);

  const handleLeaveRoom = useCallback(() => {
    studyScreen.stopScreenShare(false);
    releaseSession();
    setCopyReportStatus('');
    setPolicy('auto');
    setRoomLocked(false);
    setPendingHostKnocks([]);
    setVoiceMasterVolume(1);
    setCodeCopyStatus('idle');
    setAutoplayBlockedPeers({});
    closeCompanionLink();
    if (activeSession) forgetSession(activeSession);
    setDrafts(EMPTY_DRAFTS);
    clientRef.current?.leave();
    clientRef.current = null;
    setMode('study');
    setPresenter(null);
    setActiveSession(null);
    setPeers([]);
    setSignalingError(null);
    setActionError(null);
    setConnectionState('disconnected');
    dispatchUi({ type: 'reset' });
    navigateTo('/');
  }, [activeSession, closeCompanionLink, navigateTo, releaseSession, studyScreen]);

  const handleCopyRoomCode = useCallback(async () => {
    if (!activeSession) return;
    const ok = await copyTextWithFallback(activeSession.roomCode);
    setCodeCopyStatus(ok ? 'copied' : 'denied');
    if (ok) {
      window.setTimeout(() => setCodeCopyStatus('idle'), 2000);
    }
  }, [activeSession]);

  const handleCopyInvite = useCallback(async () => {
    const urlToCopy = activeSession?.inviteUrl ?? window.location.href;
    const copied = await copyTextWithFallback(urlToCopy);
    setCopyStatus(copied ? 'copied' : 'denied');
    if (copied) {
      window.setTimeout(() => setCopyStatus('idle'), 2500);
    }
  }, [activeSession]);

  const handleKnockDecision = useCallback((knockId: string, decision: 'approve' | 'deny') => {
    clientRef.current?.sendKnockDecision(knockId, decision);
    setPendingHostKnocks((prev) => prev.filter((k) => k.knockId !== knockId));
  }, []);

  const handleJoinByCodeSubmit = useCallback(async () => {
    const raw = joinCodeInput.trim();
    if (!raw) {
      setJoinCodeError('Enter a 6-character room code or paste an invite link.');
      return;
    }

    if (raw.includes('/room/') && raw.includes('#')) {
      try {
        const parsed = parseInviteUrl(
          raw.startsWith('http') ? raw : `${window.location.origin}${raw}`
        );
        if (parsed.ok) {
          setJoinCodeError(null);
          if (profileName.trim()) {
            setGuestNickname(profileName.trim());
          }
          window.history.pushState(null, '', `/room/${parsed.roomCode}#${parsed.fragmentSecret}`);
          syncLocation();
          return;
        }
      } catch {
        // Fall through to room code validation.
      }
    }

    const normalizedCode = raw.toUpperCase().replace(/\s+/g, '');
    if (!isValidRoomCode(normalizedCode)) {
      setJoinCodeError('Enter a valid 6-character room code (or paste a full invite link).');
      return;
    }

    const displayName = profileName.trim() || 'Guest';

    setBusyAction('join');
    setJoinCodeError(null);
    setKnockOutcome(null);
    try {
      const knocked = await knockRoom(normalizedCode, displayName);
      setPendingGuestKnock({
        roomCode: normalizedCode,
        knockId: knocked.knockId,
        knockToken: knocked.knockToken,
        displayName,
        expiresAt: knocked.expiresAt,
      });
    } catch (err) {
      setJoinCodeError(friendlyApiError(err));
    } finally {
      setBusyAction(null);
    }
  }, [joinCodeInput, profileName, syncLocation]);

  const handleCancelKnock = useCallback(() => {
    setPendingGuestKnock(null);
    setKnockOutcome(null);
  }, []);

  // Poll waiting-room status every 1.5s while a guest knock is pending.
  useEffect(() => {
    if (!pendingGuestKnock) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      try {
        const res = await pollKnockStatus(
          pendingGuestKnock.roomCode,
          pendingGuestKnock.knockId,
          pendingGuestKnock.knockToken
        );
        if (cancelled) return;
        if (res.status === 'pending') return;
        if (res.status === 'denied') {
          setPendingGuestKnock(null);
          setKnockOutcome('The host declined your request to join this room.');
          return;
        }
        if (res.status === 'expired') {
          setPendingGuestKnock(null);
          setKnockOutcome('Your join request expired. Ask the host for a new code or invite link.');
          return;
        }
        if (res.status !== 'approved') return;
        setPendingGuestKnock(null);
        setKnockOutcome(null);
        setMode(res.mode);
        setRoomLocked(res.locked);
        window.history.pushState(null, '', `/room/${res.roomCode}`);
        syncLocation();
        startSignalingSession({
          roomCode: res.roomCode,
          peerId: res.peerId,
          role: res.role,
          nickname: res.nickname,
          wsTicket: res.wsTicket,
          sessionToken: res.sessionToken,
          expiresAt: res.expiresAt,
          inviteUrl: null,
        });
      } catch (err) {
        if (cancelled) return;
        setPendingGuestKnock(null);
        setKnockOutcome(friendlyApiError(err));
      }
    };
    const id = window.setInterval(() => {
      void poll();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [pendingGuestKnock, startSignalingSession, syncLocation]);

  // A reload or closed tab drops the socket but keeps the session, so it can resume.
  useEffect(() => {
    if (!activeSession) return;
    const hide = () => {
      closeCompanionLink();
      clientRef.current?.disconnect();
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
    };
  }, [activeSession, closeCompanionLink]);

  useEffect(() => {
    if (activeSession) saveDrafts(draftKey(activeSession), activeSession.expiresAt, drafts);
  }, [activeSession, drafts]);

  const hasUnpublished = drafts.tray.length > 0 || drafts.incoming.length > 0;
  useEffect(() => {
    if (!activeSession || !hasUnpublished) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [activeSession, hasUnpublished]);

  // Return to the room after a reload: same tab, same seat, no invite needed.
  useEffect(() => {
    purgeExpiredDrafts();
    if (!resumable) return;
    let cancelled = false;
    void (async () => {
      try {
        const [ticket, saved] = await Promise.all([
          requestReconnectTicket(resumable.roomCode, resumable.sessionToken),
          loadDrafts(draftKey(resumable)),
        ]);
        if (cancelled) return;
        if (saved) setDrafts(saved);
        setMode(ticket.mode ?? 'study');
        startSignalingSession({ ...resumable, wsTicket: ticket.wsTicket });
        setResumable(null);
      } catch (err) {
        if (cancelled) return;
        // Only a definite refusal drops the seat and drafts. Offline, 5xx or a full room can pass.
        if (err instanceof ApiError && [400, 403, 404].includes(err.status)) {
          forgetSession(resumable);
          setResumable(null);
        } else {
          setResumeFailed(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [resumable, resumeAttempt, startSignalingSession]);

  const retryResume = useCallback(() => {
    setResumeFailed(false);
    setResumeAttempt((n) => n + 1);
  }, []);
  useEffect(() => {
    if (!resumeFailed) return;
    window.addEventListener('online', retryResume);
    return () => window.removeEventListener('online', retryResume);
  }, [resumeFailed, retryResume]);

  const handleCopyPilotReport = useCallback(async () => {
    const peersInfo = rtc.diagnosticPeers();
    if (activeCompanion) {
      peersInfo.push({
        connectionState: activeCompanion.diagnostics.connectionState,
        iceConnectionState: activeCompanion.diagnostics.iceConnectionState,
        routeClass: activeCompanion.route,
        dataChannelState: activeCompanion.controlChannel?.readyState ?? 'closed',
      });
    }
    const health = await fetch('/api/health')
      .then((res) => res.json())
      .catch(() => ({}));
    const copied = await copyTextWithFallback(
      pilotReport({
        roomMode: mode,
        faceVideoActive: rtc.faceCameraActive,
        screenShareActive: Boolean(presenter),
        health,
        userAgent,
        relayPolicy: policy,
        roomPeerCount: peers.length,
        companionPaired: Boolean(activeCompanion),
        deckPageCount: rtc.deck.length,
        liveDeskActive: Boolean(rtc.liveDesk || rtc.remoteLiveDesk),
        peers: peersInfo,
      })
    );
    setCopyReportStatus(copied ? 'Report copied' : 'Clipboard unavailable');
  }, [activeCompanion, mode, peers.length, policy, presenter, rtc, userAgent]);

  const handleBackToLanding = useCallback(() => {
    setActionError(null);
    navigateTo('/');
  }, [navigateTo]);

  const handleDeleteVaultDeck = useCallback(async (vaultId: string) => {
    await getStudyVault().deleteDeck(vaultId);
    setOpenVaultDeck(null);
    setVaultVersion((v) => v + 1);
  }, []);

  // -------------------------------------------------------------------------
  // Exclusive Layout Routing
  // -------------------------------------------------------------------------

  // 1. Standalone Offline Vault Deck Viewer (100dvh, zero CommonLounge chrome).
  if (openVaultDeck) {
    return (
      <Suspense
        fallback={
          <div className="vault-viewer-layout" data-testid="vault-deck-viewer">
            <p className="muted-text" style={{ margin: 'auto' }}>
              Opening offline study deck…
            </p>
          </div>
        }
      >
        <VaultDeckViewer
          deck={openVaultDeck}
          onClose={() => setOpenVaultDeck(null)}
          onDelete={(id) => {
            void handleDeleteVaultDeck(id);
          }}
        />
      </Suspense>
    );
  }

  // 2. Companion Phone Scene (100dvh, zero CommonLounge chrome).
  if (isPairPath) {
    return (
      <div className="companion-scene-shell">
        {!bannerDismissed && inAppDetection.isInApp && (
          <InAppBrowserBanner
            detection={inAppDetection}
            copyLabel="Copy pairing link"
            copyStatus={copyStatus}
            onCopyInvite={() => {
              void handleCopyInvite();
            }}
            onContinueAnyway={() => setBannerDismissed(true)}
          />
        )}
        <Suspense
          fallback={
            <section className="card" style={{ margin: 'auto' }}>
              <p className="muted-text">Loading companion camera…</p>
            </section>
          }
        >
          <CompanionView
            currentHref={locationState.href}
            currentOrigin={locationState.origin}
            onExit={handleBackToLanding}
          />
        </Suspense>
      </div>
    );
  }

  if (!activeSession && resumable) {
    return (
      <section className="card" style={{ margin: 'auto' }} role="status" data-testid="resuming-room">
        <p className="muted-text">
          {resumeFailed
            ? `Could not rejoin room ${resumable.roomCode} yet. Your unpublished drafts are kept on this device.`
            : `Rejoining room ${resumable.roomCode}…`}
        </p>
        {resumeFailed && (
          <div className="action-row">
            <button type="button" className="btn btn-primary" onClick={retryResume} data-testid="resume-retry">
              Try again
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                forgetSession(resumable);
                setResumable(null);
                navigateTo('/');
              }}
            >
              Leave and discard drafts
            </button>
          </div>
        )}
      </section>
    );
  }

  // 3. Active Room Session (exclusive PrivateTimeScene OR SharedStudio).
  if (activeSession) {
    return (
      <div
        key={`${activeSession.roomCode}:${activeSession.peerId}`}
        className="room-session-root"
        data-mode={mode}
      >
        <MediaRuntime
          remoteStreams={rtc.remoteStreams}
          peerVolumes={effectivePeerVolumes}
          peerLocalMuted={peerLocalMuted}
          onAutoplayBlocked={handleAutoplayBlocked}
          unlockSignal={unlockAudioSignal}
        />

        <RoomOverlayHost
          isHost={activeSession.role === 'host'}
          pendingHostKnocks={pendingHostKnocks}
          onKnockDecision={handleKnockDecision}
          connectionState={connectionState}
          isMuted={rtc.isMuted}
          onReconnect={() => {
            setSignalingError(null);
            clientRef.current?.reconnectNow();
          }}
          autoplayBlocked={autoplayBlocked}
          onUnlockAudio={() => setUnlockAudioSignal((n) => n + 1)}
          micError={rtc.micError}
          signalingError={signalingError}
          shortcutsOpen={uiState.overlay === 'shortcuts'}
          onCloseShortcuts={() => dispatchUi({ type: 'set-overlay', overlay: 'none' })}
        />

        {mode === 'call' ? (
          <Suspense
            fallback={
              <div className="call-workspace" data-testid="video-call-workspace">
                <p className="muted-text" style={{ margin: 'auto', color: '#fff' }}>
                  Loading PrivateTime…
                </p>
              </div>
            }
          >
            <VideoCallWorkspace
              roomCode={activeSession.roomCode}
              isHost={activeSession.role === 'host'}
              roomLocked={roomLocked}
              hasInviteUrl={Boolean(activeSession.inviteUrl)}
              me={activeSession.peerId}
              peers={peers}
              links={rtc.links}
              states={rtc.peerStates}
              routes={rtc.routes}
              connected={connectionState === 'connected'}
              isMuted={rtc.isMuted}
              pushToTalkActive={rtc.pushToTalkActive}
              localFaceStream={rtc.localFaceStream}
              faceCameraActive={rtc.faceCameraActive}
              faceCameraBusy={rtc.faceCameraBusy}
              faceCameraError={rtc.faceCameraError}
              selfMirrored={rtc.selfMirrored}
              canFlipCamera={rtc.canFlipCamera}
              videoInputDevices={rtc.videoInputDevices}
              selectedCameraId={rtc.selectedCameraId}
              remoteFaceStreams={rtc.remoteFaceStreams}
              remoteFaceActive={rtc.remoteFaceActive}
              remoteMicMuted={rtc.remoteMicMuted}
              speakingByPeer={speakingByPeer}
              raisedHands={rtc.raisedHands}
              presenter={presenter}
              peerVolumes={peerVolumes}
              peerLocalMuted={peerLocalMuted}
              onToggleMic={() => {
                void rtc.toggleMic();
              }}
              onToggleCamera={() => {
                void rtc.toggleFaceCamera();
              }}
              onStopCamera={rtc.stopFaceCamera}
              onFlipCamera={() => {
                void rtc.flipCamera();
              }}
              onToggleMirror={rtc.toggleSelfMirror}
              onSelectCamera={(id) => {
                void rtc.selectVideoInput(id);
              }}
              onCopyInvite={() => {
                void handleCopyInvite();
              }}
              onSwitchMode={(nextMode) => {
                clientRef.current?.setRoomState({ type: 'room-mode-set', mode: nextMode });
              }}
              onToggleLock={() => {
                clientRef.current?.setRoomLock(!roomLocked);
              }}
              onClaimStage={claim}
              onPeerVolumeChange={handlePeerVolumeChange}
              onPeerLocalMuteToggle={handlePeerLocalMuteToggle}
              onLeaveRoom={handleLeaveRoom}
            />
          </Suspense>
        ) : (
          <SharedStudio
            mode={mode}
            roomCode={activeSession.roomCode}
            peerId={activeSession.peerId}
            isHost={activeSession.role === 'host'}
            sessionToken={activeSession.sessionToken}
            hasInviteUrl={Boolean(activeSession.inviteUrl)}
            connectionState={connectionState}
            peers={peers}
            presenter={presenter}
            roomLocked={roomLocked}
            policy={policy}
            copyStatus={copyStatus}
            codeCopyStatus={codeCopyStatus}
            copyReportStatus={copyReportStatus}
            rtc={rtc}
            studyScreen={studyScreen}
            speakingByPeer={speakingByPeer}
            activeCompanion={activeCompanion}
            drafts={drafts}
            onDraftsChange={setDrafts}
            canvasTool={canvasTool}
            onCanvasToolChange={setCanvasTool}
            vaultForbiddenTokens={vaultForbiddenTokens}
            peerVolumes={peerVolumes}
            peerLocalMuted={peerLocalMuted}
            voiceMasterVolume={voiceMasterVolume}
            onVoiceMasterVolumeChange={setVoiceMasterVolume}
            onPeerVolumeChange={handlePeerVolumeChange}
            onPeerLocalMuteToggle={handlePeerLocalMuteToggle}
            uiState={uiState}
            dispatchUi={dispatchUi}
            onSwitchMode={(nextMode) => {
              clientRef.current?.setRoomState({ type: 'room-mode-set', mode: nextMode });
            }}
            onToggleLock={() => {
              clientRef.current?.setRoomLock(!roomLocked);
            }}
            onSetRelayPolicy={(nextPolicy) => {
              clientRef.current?.setRelayPolicy(nextPolicy);
            }}
            onKickPeer={(targetPeerId) => {
              clientRef.current?.kickPeer(targetPeerId);
            }}
            onCopyInvite={() => {
              void handleCopyInvite();
            }}
            onCopyCode={() => {
              void handleCopyRoomCode();
            }}
            onCopyPilotReport={() => {
              void handleCopyPilotReport();
            }}
            onRevokeCompanion={handleRevokeCompanion}
            onClaimStage={claim}
            onLeaveRoom={handleLeaveRoom}
          />
        )}
      </div>
    );
  }

  // 4. EntryLayout (Knock waiting, Invite preview, or Invalid invite).
  if (pendingGuestKnock || isRoomPath) {
    return (
      <div className="entry-layout">
        <header className="top">
          <div className="brand">
            <ModeIcon path="M4 21V3h10a6 6 0 010 12H9V8h5M9 19h11" />
            <span className="brand-name">Platform Lounge</span>
          </div>
          <div className="top-bar-actions">
            <Profile
              name={profileName}
              theme={themePreference}
              choose={setTheme}
              reset={() => {
                setVaultCount(0);
                setVaultVersion((v) => v + 1);
              }}
              save={(name) => {
                setProfileName(name);
                setGuestNickname(name);
              }}
            />
          </div>
        </header>

        <main className="entry-main">
          {!bannerDismissed && inAppDetection.isInApp && (
            <InAppBrowserBanner
              detection={inAppDetection}
              copyLabel="Copy invite"
              copyStatus={copyStatus}
              onCopyInvite={() => {
                void handleCopyInvite();
              }}
              onContinueAnyway={() => setBannerDismissed(true)}
            />
          )}

          {pendingGuestKnock ? (
            <section
              className="card entry-card"
              aria-labelledby="knock-waiting-heading"
              data-testid="knock-waiting-screen"
            >
              <span className="room-code pulse">{pendingGuestKnock.roomCode}</span>
              <h1 id="knock-waiting-heading" className="hero-title">
                Asking to join{' '}
                {previewMode === 'call'
                  ? 'PrivateTime'
                  : previewMode === 'study'
                    ? 'StudyLounge'
                    : previewMode === 'hangout'
                      ? 'Hangout'
                      : 'room'}
              </h1>
              <p className="lead-text">Waiting for the host to approve your request.</p>
              <p className="reassure">
                Joining as {pendingGuestKnock.displayName}, mic muted, camera off
              </p>
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleCancelKnock}
                  data-testid="knock-cancel-button"
                >
                  Cancel
                </button>
              </div>
            </section>
          ) : parsedInvite?.ok ? (
            <section
              className="card entry-card"
              aria-labelledby="invite-heading"
              data-testid="invite-preview-view"
            >
              <div className="entry-card-head">
                <div>
                  <p className="eyebrow">Guest invite</p>
                  <h1 id="invite-heading" className="hero-title">
                    Room{' '}
                    <span className="room-code" data-testid="room-code">
                      {parsedInvite.roomCode}
                    </span>
                  </h1>
                </div>
                {previewLimited && (
                  <p className="muted-text" role="status">
                    Too many lookups right now, so the room type is hidden. You can still join.
                  </p>
                )}
                {previewMode && (
                  <span className="badge badge-neutral" data-testid="invite-mode">
                    {previewMode === 'call'
                      ? 'Video Call'
                      : previewMode === 'hangout'
                        ? 'Hangout Lounge'
                        : 'Study Room'}
                  </span>
                )}
              </div>

              <p className="reassure">You join muted with your camera off. Nothing is stored on a server.</p>

              <div className="field-group">
                <label htmlFor="guest-nickname" className="field-label">
                  Your display name <span aria-hidden="true">*</span>
                </label>
                <input
                  id="guest-nickname"
                  type="text"
                  className="text-input"
                  maxLength={32}
                  required
                  value={guestNickname}
                  onChange={(e) => {
                    setGuestNickname(e.target.value);
                    if (actionError) setActionError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !busyAction && guestNickname.trim()) {
                      void handleJoinRoom();
                    }
                  }}
                  placeholder="Enter your name to join"
                  data-testid="guest-nickname-input"
                />
              </div>

              {actionError && (
                <div className="feedback feedback-error" role="alert" data-testid="action-error">
                  {actionError}
                </div>
              )}

              <div className="action-stack">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction !== null || guestNickname.trim().length === 0}
                  onClick={() => {
                    void handleJoinRoom();
                  }}
                  data-testid="join-room-button"
                >
                  {busyAction === 'join' ? 'Joining room…' : 'Join room'}
                </button>

                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    void handleCopyInvite();
                  }}
                  data-testid="copy-invite-button"
                >
                  {copyStatus === 'copied' ? 'Invite copied' : 'Copy invite'}
                </button>
              </div>

              {copyStatus === 'copied' && (
                <p className="feedback feedback-success" role="status" data-testid="copy-feedback">
                  Full invite link copied (including the secret fragment).
                </p>
              )}

              {copyStatus === 'denied' && (
                <div className="feedback feedback-error" role="alert" data-testid="permission-error">
                  <strong>Clipboard access was blocked by this browser.</strong> Copy the full
                  invite URL directly from your address bar or open in Chrome or Safari.
                </div>
              )}

              <details className="privacy-box" aria-labelledby="privacy-notice-heading">
                <summary id="privacy-notice-heading">Privacy &amp; connection notice</summary>
                <ul className="privacy-list">
                  <li>
                    <strong>Direct P2P connection:</strong> Calls connect directly between devices
                    when possible, exposing your IP to room participants (or a relay when direct
                    routes fail).
                  </li>
                  <li>
                    <strong>No server storage:</strong> Voice, video, chat, reactions, shared
                    screens, and study pages are never stored on our servers.
                  </li>
                  <li>
                    <strong>Secret fragment scrubbed:</strong> Your invite secret stays in the URL
                    fragment until join, then is removed from browser history automatically.
                  </li>
                  <li>
                    <strong>Local downloads persist:</strong> Saved vault decks or PDFs stay on your
                    device until you delete them.
                  </li>
                </ul>
              </details>

              <div className="card-footer">
                <button type="button" className="link-button" onClick={handleBackToLanding}>
                  Back to Common Lounge
                </button>
              </div>
            </section>
          ) : (
            <section
              className="card entry-card"
              aria-labelledby="invalid-invite-heading"
              data-testid="invalid-invite-view"
            >
              <p className="eyebrow">Invite check</p>
              <h1 id="invalid-invite-heading" className="hero-title">
                {getInviteErrorCopy(parsedInvite?.reason ?? 'invalid_room_code').title}
              </h1>
              <p className="lead-text">
                {getInviteErrorCopy(parsedInvite?.reason ?? 'invalid_room_code').detail}
              </p>
              <div className="action-stack">
                <button type="button" className="btn btn-primary" onClick={handleBackToLanding}>
                  Return to Common Lounge
                </button>
              </div>
            </section>
          )}
        </main>
      </div>
    );
  }

  // 5. CommonLayout (Landing Hub `/`).
  return (
    <div className="common-layout">
      <header className="top">
        <div className="brand">
          <ModeIcon path="M4 21V3h10a6 6 0 010 12H9V8h5M9 19h11" />
          <span className="brand-name">Platform Lounge</span>
        </div>
        <div className="top-bar-actions">
          <button
            type="button"
            className="vault-link"
            onClick={() =>
              document.getElementById('saved-decks-heading')?.scrollIntoView({ behavior: 'smooth' })
            }
          >
            <Archive aria-hidden="true" />
            Saved decks ({vaultCount})
          </button>
          <Profile
            name={profileName}
            theme={themePreference}
            choose={setTheme}
            reset={() => {
              setVaultCount(0);
              setVaultVersion((v) => v + 1);
            }}
            save={(name) => {
              setProfileName(name);
              setGuestNickname(name);
            }}
          />
        </div>
      </header>

      <main className="common-main">
        {kickedNotice && (
          <div className="feedback feedback-error kicked-banner" role="alert" data-testid="kicked-notice">
            <span>{kickedNotice}</span>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => setKickedNotice(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {knockOutcome && (
          <div
            className="feedback feedback-error kicked-banner"
            role="alert"
            data-testid="knock-outcome-notice"
          >
            <span>{knockOutcome}</span>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => setKnockOutcome(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {!bannerDismissed && inAppDetection.isInApp && (
          <InAppBrowserBanner
            detection={inAppDetection}
            copyLabel="Copy page link"
            copyStatus={copyStatus}
            onCopyInvite={() => {
              void handleCopyInvite();
            }}
            onContinueAnyway={() => setBannerDismissed(true)}
          />
        )}

        {canInstall && (
          <div className="install-bar" role="region" aria-label="Install app" data-testid="install-app-banner">
            <p className="install-bar-text">
              Install Platform Lounge for faster offline access to your saved study decks.
            </p>
            <div className="action-row">
              <button
                type="button"
                className="btn btn-primary btn-compact"
                onClick={() => {
                  void promptInstall();
                }}
                data-testid="install-app-button"
              >
                Install app
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={dismissInstall}
                data-testid="dismiss-install-button"
              >
                Not now
              </button>
            </div>
          </div>
        )}

        <section className="common-join-bar" aria-labelledby="join-by-code-heading" data-testid="join-by-code-card">
          <h2 id="join-by-code-heading" className="sr-only">
            Join with room code
          </h2>
          <div className="common-join-row">
            <input
              id="join-code-input"
              type="text"
              className="text-input"
              aria-label="Room code or invite link"
              value={joinCodeInput}
              onChange={(e) => {
                setJoinCodeInput(e.target.value);
                if (joinCodeError) setJoinCodeError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !busyAction) {
                  void handleJoinByCodeSubmit();
                }
              }}
              placeholder="Room code or invite link"
              data-testid="join-code-input"
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busyAction !== null || !joinCodeInput.trim()}
              onClick={() => {
                void handleJoinByCodeSubmit();
              }}
              data-testid="join-code-submit-button"
            >
              {busyAction === 'join' ? 'Requesting…' : 'Join'}
            </button>
          </div>
          {joinCodeError && (
            <div className="feedback feedback-error" role="alert" data-testid="join-code-error">
              {joinCodeError}
            </div>
          )}
        </section>

        <section className="modes-card" aria-labelledby="landing-heading" data-testid="landing-view">
          <h1 className="sr-only" id="landing-heading">
            Common Lounge
          </h1>
          {actionError && (
            <div className="feedback feedback-error" role="alert" data-testid="action-error">
              {actionError}
            </div>
          )}
          <div className="modes">
            <article>
              <span className="mode-icon mode-call"><Video aria-hidden="true" /></span>
              <div>
                <h2>PrivateTime</h2>
                <p>Video call with up to four people</p>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busyAction !== null}
                onClick={() => void handleStartRoom('call')}
                data-testid="start-call-button"
              >
                Start video call
              </button>
            </article>

            <article>
              <span className="mode-icon mode-study"><BookOpen aria-hidden="true" /></span>
              <div>
                <h2>StudyLounge</h2>
                <p>Share pages, draw together, focus timer</p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busyAction !== null}
                onClick={() => void handleStartRoom('study')}
                data-testid="start-room-button"
              >
                {busyAction === 'create' ? 'Starting room…' : 'Start study room'}
              </button>
            </article>

            <article>
              <span className="mode-icon mode-hangout"><Clapperboard aria-hidden="true" /></span>
              <div>
                <h2>Hangout</h2>
                <p>Watch videos in sync and chat</p>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busyAction !== null}
                onClick={() => void handleStartRoom('hangout')}
                data-testid="start-hangout-button"
              >
                Start hangout lounge
              </button>
            </article>
          </div>
        </section>

        <VaultSection
          key={vaultVersion}
          onCount={setVaultCount}
          onOpenDeck={(deck) => setOpenVaultDeck(deck)}
        />
      </main>
    </div>
  );
}

export default App;
