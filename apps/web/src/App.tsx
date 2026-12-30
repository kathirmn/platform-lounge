import { computeTimerRemainingMs, formatTimerDisplay, type StudyTimerState } from '@platform-lounge/protocol';
import { Profile, ModeIcon } from './profile/Profile';
import { identity } from './profile/settings';
import { Filmstrip } from './video/Filmstrip';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { InkTool } from '@platform-lounge/ink';
import {
  createSyntheticInviteUrl,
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
import { EMPTY_DRAFTS, dropUnreviewedPhoneDrafts, receiveDraft, type DraftState } from './deck/draftTray';
import { LiveDeskPanel } from './desk-camera/LiveDeskPanel';
import { copyTextWithFallback } from './lib/clipboard';
import { detectInAppBrowser } from './lib/inAppBrowser';
import { useInstallPrompt } from './pwa/useInstallPrompt';
import {
  OwnerCompanionPanel,
  type ActiveCompanionHandle,
} from './room/OwnerCompanionPanel';
import { pilotReport } from './room/pilot';
import { RelayStatus } from './room/RelayStatus';
import { RoomMediaPanel } from './room/RoomMediaPanel';
import { RouteBadge } from './room/RouteBadge';
import { StudyTimer } from './room/StudyTimer';
import { useRoomShortcuts } from './room/useRoomShortcuts';
import { useStudyRoomRtc } from './room/useStudyRoomRtc';
import { useStudyScreenShare } from './room/useStudyScreenShare';
import {
  ApiError,
  SignalingClient,
  createRoom,
  exchangeInvite,
  knockRoom,
  pollKnockStatus,
  type ConnectionState,
} from './signaling/client';
import { useTheme, type ThemePreference } from './theme/useTheme';
import { VaultSection } from './vault/VaultSection';
import { StudyScreenStage } from './video/StudyScreenStage';
import { StudyVideoStrip } from './video/StudyVideoStrip';

const CompanionView = lazy(() =>
  import('./companion/CompanionView').then((m) => ({ default: m.CompanionView }))
);
const HangoutWorkspace = lazy(() =>
  import('./hangout/HangoutWorkspace').then((m) => ({ default: m.HangoutWorkspace }))
);
const VideoCallWorkspace = lazy(() =>
  import('./call/VideoCallWorkspace').then((m) => ({ default: m.VideoCallWorkspace }))
);

interface AppProps {
  /** Optional User-Agent override for deterministic unit testing. */
  readonly userAgentOverride?: string;
}

type CopyStatus = 'idle' | 'copied' | 'denied';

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
        return 'This study room was not found or has expired. Ask the host for a new invite.';
      case 'invalid_invite':
        return 'The invite secret was not accepted for this room. Ask the host to share the link again.';
      case 'room_locked':
        return 'This room is currently locked by the host. Ask the host to unlock the room before joining.';
      case 'room_full':
        return 'This study room already has 4 participants.';
      case 'rate_limited':
        return 'Too many join requests right now. Wait a moment and try again.';
      default:
        return 'Could not connect to room signaling right now. Please try again.';
    }
  }
  return 'Network error while connecting to room signaling. Please try again.';
}

export function App({ userAgentOverride }: AppProps) {
  const [locationState, setLocationState] = useState(getRouteLocation);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [policy, setPolicy] = useState<'auto' | 'direct-only'>('auto');
  const [copyReportStatus, setCopyReportStatus] = useState('');
  const [showPermissionHelp, setShowPermissionHelp] = useState(false);

  // Phase 1 form & live signaling state (kept strictly in memory).
  const [profileName, setProfileName] = useState(() => identity());
  const [vaultCount, setVaultCount] = useState(0);
  const [vaultVersion, setVaultVersion] = useState(0);
  const [hostNickname, setHostNickname] = useState(profileName || 'Host');
  const [guestNickname, setGuestNickname] = useState(profileName);
  const [busyAction, setBusyAction] = useState<'create' | 'join' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [activeSession, setActiveSession] = useState<ActiveRoomSession | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [mode, setMode] = useState<RoomMode>('study');
  const [previewMode, setPreviewMode] = useState<RoomMode>();
  const [presenter, setPresenter] = useState<string | null>(null);
  const studyCamera = useRef(false);
  const claim = useCallback((active: boolean) =>
    clientRef.current?.setRoomState({ type: 'stage-set', active }) ?? false, []);
  const [peers, setPeers] = useState<readonly PeerInfo[]>([]);
  const [doInstanceId, setDoInstanceId] = useState<string | null>(null);
  const [lastWakeInfo, setLastWakeInfo] = useState<{
    doInstanceId: string;
    rosterCount: number;
    checkedAt: string;
  } | null>(null);
  const [signalingError, setSignalingError] = useState<string | null>(null);

  const clientRef = useRef<SignalingClient | null>(null);
  const companionPcRef = useRef<CompanionPeerConnection | null>(null);
  const companionPeerIdRef = useRef<string | null>(null);
  const [activeCompanion, setActiveCompanion] = useState<ActiveCompanionHandle | null>(null);
  const [drafts, setDrafts] = useState<DraftState>(EMPTY_DRAFTS);
  const incomingSignalRef = useRef<
    ((msg: Extract<import('@platform-lounge/protocol').ServerSignalingMessage, { type: 'offer' | 'answer' | 'ice' }>) => void) | null
  >(null);

  const rtc = useStudyRoomRtc({
    roomMode: mode,
    roomCode: activeSession?.roomCode ?? null,
    activePeerId: activeSession?.peerId ?? null,
    isHost: activeSession?.role === 'host',
    localNickname: activeSession?.nickname ?? 'Student',
    peers,
    signalingConnectionState: connectionState,
    companionRoute: activeCompanion
      ? activeCompanion.rtcState === 'connected' ? activeCompanion.route : 'unverified'
      : null,
    clientRef,
  });

  const { preference: themePreference, setTheme } = useTheme();
  const [canvasTool, setCanvasTool] = useState<InkTool>('pen');
  const [roomLocked, setRoomLocked] = useState(false);
  const [kickedNotice, setKickedNotice] = useState<string | null>(null);
  const jump = (selector: string) => document.querySelector(selector)?.scrollIntoView({block:'center'});
  const trigger = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.click();
  const [sideRailOpen, setSideRailOpen] = useState(true);
  const [timerOpen, setTimerOpen] = useState(true);
  const [peerVolumes, setPeerVolumes] = useState<Record<string, number>>({});
  const [peerLocalMuted, setPeerLocalMuted] = useState<Record<string, boolean>>({});
  const [voiceMasterVolume, setVoiceMasterVolume] = useState(1);
  const [codeCopyStatus, setCodeCopyStatus] = useState<CopyStatus>('idle');
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joinCodeNickname, setJoinCodeNickname] = useState(profileName);
  const [joinCodeError, setJoinCodeError] = useState<string | null>(null);
  const [pendingGuestKnock, setPendingGuestKnock] = useState<{
    readonly roomCode: string;
    readonly knockId: string;
    readonly knockToken: string;
    readonly displayName: string;
    readonly expiresAt: number;
  } | null>(null);
  const [knockOutcome, setKnockOutcome] = useState<string | null>(null);
  const [pendingHostKnocks, setPendingHostKnocks] = useState<readonly ServerKnockRequestMessage[]>([]);
  const [studyStageTab, setStudyStageTab] = useState<'screen' | 'deck'>('screen');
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
  // A camera enabled only for Hangout does not grant consent for Study.
  useEffect(() => {
    if (!rtc.faceCameraActive) studyCamera.current = false;
    else if (mode === 'study' && prevModeRef.current === 'study') studyCamera.current = true;
  }, [mode, rtc.faceCameraActive]);
  const prevModeRef = useRef<RoomMode>(mode);
  useEffect(() => {
    if (prevModeRef.current !== mode) {
      if (mode === 'study' && (prevModeRef.current === 'call' || !studyCamera.current)) {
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

  useEffect(() => {
    if (studyScreen.isAnyoneSharing) {
      setStudyStageTab('screen');
    }
  }, [studyScreen.isAnyoneSharing]);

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

  useEffect(() => {
    setPreviewMode(undefined);
    const code = pendingGuestKnock?.roomCode ?? (parsedInvite?.ok ? parsedInvite.roomCode : null);
    if (!code) return;
    const abort = new AbortController();
    void fetch(`/api/rooms/${code}/mode`, { signal: abort.signal })
      .then(r => r.json()).then(({ mode }) => {
        if (!abort.signal.aborted && (mode === 'study' || mode === 'hangout' || mode === 'call')) setPreviewMode(mode);
      }).catch(() => undefined);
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
      setLastWakeInfo(null);
      setDoInstanceId(null);
      setPeers([]);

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
              // The Worker removed this socket. Rebuild this browser's incident links
              // from fresh presence, retaining the microphone and its mute choice.
              setPeers([]);
              closeCompanionLink();
            }
          },
          onAuthenticated: (info) => {
            setDoInstanceId(info.doInstanceId);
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
            setDoInstanceId(null);
            setLastWakeInfo(null);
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
          onWakeAck: (info) => {
            setDoInstanceId(info.doInstanceId);
            setLastWakeInfo({
              doInstanceId: info.doInstanceId,
              rosterCount: info.rosterCount,
              checkedAt: new Date().toLocaleTimeString(),
            });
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
                    prev?.pairGen === info.pairGen && prev.route !== route ? { ...prev, route } : prev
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
            // A dropped phone link keeps the photos the owner already received.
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

  const handleStartStudyRoom = useCallback(async (mode: RoomMode = 'study') => {
    setBusyAction('create');
    setActionError(null);
    setKickedNotice(null);
    setRoomLocked(false);
    setCopyStatus('idle');
    try {
      const created = await createRoom(hostNickname.trim() || 'Host', mode);
      setMode(created.mode ?? 'study');
      const inviteUrl = `${window.location.origin}/room/${created.roomCode}#${created.inviteSecret}`;

      // Keep host URL clean without exposing the invite secret in history.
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
  }, [hostNickname, startSignalingSession, syncLocation]);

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
      // Immediately scrub the invite secret from browser history once exchanged.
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
    setShowPermissionHelp(false);
    setHostNickname(identity() || 'Host');
    setGuestNickname(identity());
    setPolicy('auto');
    setRoomLocked(false);
    setPendingHostKnocks([]);
    setVoiceMasterVolume(1);
    setCodeCopyStatus('idle');
    closeCompanionLink();
    setDrafts(EMPTY_DRAFTS);
    clientRef.current?.leave();
    clientRef.current = null;
    setMode('study');
    setPresenter(null);
    setActiveSession(null);
    setPeers([]);
    setDoInstanceId(null);
    setLastWakeInfo(null);
    setSignalingError(null);
    setActionError(null);
    setConnectionState('disconnected');
    navigateTo('/');
  }, [closeCompanionLink, navigateTo, releaseSession, studyScreen]);

  const handleCopyRoomCode = useCallback(async () => {
    if (!activeSession) return;
    const ok = await copyTextWithFallback(activeSession.roomCode);
    setCodeCopyStatus(ok ? 'copied' : 'denied');
    if (ok) {
      window.setTimeout(() => setCodeCopyStatus('idle'), 2000);
    }
  }, [activeSession]);

  const handleKnockDecision = useCallback((knockId: string, decision: 'approve' | 'deny') => {
    const row = document.querySelector<HTMLElement>(`[data-testid="knock-request-${CSS.escape(knockId)}"]`);
    if (row) {
      const ghost = row.cloneNode(true) as HTMLElement;
      ghost.inert = true;
      ghost.removeAttribute('data-testid');
      ghost.querySelectorAll('[data-testid]').forEach(el => el.removeAttribute('data-testid'));
      const rect = row.getBoundingClientRect();
      Object.assign(ghost.style, {position:'fixed', top:rect.top+'px', left:rect.left+'px',
        width:rect.width+'px', zIndex:42, background:'var(--surface)'});
      document.body.appendChild(ghost);
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      ghost.animate([{opacity:1},{opacity:0,transform:reduced ? 'none' : 'translateY(-8px)'}],
        {duration: reduced ? 150 : 180}).finished.then(() => ghost.remove(), () => ghost.remove());
    }
    clientRef.current?.sendKnockDecision(knockId, decision);
    setPendingHostKnocks((prev) => prev.filter((k) => k.knockId !== knockId));
  }, []);

  const handleJoinByCodeSubmit = useCallback(async () => {
    const raw = joinCodeInput.trim();
    if (!raw) {
      setJoinCodeError('Enter a 6-character room code or paste an invite link.');
      return;
    }

    // Smart input: if user pasted a full invite link (/room/:code#<secret>), route straight into instant invite flow.
    if (raw.includes('/room/') && raw.includes('#')) {
      try {
        const parsed = parseInviteUrl(raw.startsWith('http') ? raw : `${window.location.origin}${raw}`);
        if (parsed.ok) {
          setJoinCodeError(null);
          if (joinCodeNickname.trim()) {
            setGuestNickname(joinCodeNickname.trim());
          }
          window.history.pushState(null, '', `/room/${parsed.roomCode}#${parsed.fragmentSecret}`);
          syncLocation();
          return;
        }
      } catch {
        // Fall through to code validation.
      }
    }

    const normalizedCode = raw.toUpperCase().replace(/\s+/g, '');
    if (!isValidRoomCode(normalizedCode)) {
      setJoinCodeError('Enter a valid 6-character room code (or paste a full invite link).');
      return;
    }

    const name = joinCodeNickname.trim();
    if (!name) {
      setJoinCodeError('Enter your display name to ask the host to join.');
      return;
    }

    setBusyAction('join');
    setJoinCodeError(null);
    setKnockOutcome(null);
    try {
      const knocked = await knockRoom(normalizedCode, name);
      setPendingGuestKnock({
        roomCode: normalizedCode,
        knockId: knocked.knockId,
        knockToken: knocked.knockToken,
        displayName: name,
        expiresAt: knocked.expiresAt,
      });
    } catch (err) {
      setJoinCodeError(friendlyApiError(err));
    } finally {
      setBusyAction(null);
    }
  }, [joinCodeInput, joinCodeNickname, syncLocation]);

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
        // Approved! Enter room muted with camera OFF.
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

  useEffect(() => {
    if (!activeSession) return;
    const leave = () => flushSync(handleLeaveRoom);
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, [activeSession, handleLeaveRoom]);

  const copyReport = async () => {
    const peersInfo = rtc.diagnosticPeers();
    if (activeCompanion) peersInfo.push({
      connectionState: activeCompanion.diagnostics.connectionState,
      iceConnectionState: activeCompanion.diagnostics.iceConnectionState,
      routeClass: activeCompanion.route,
      dataChannelState: activeCompanion.controlChannel?.readyState ?? 'closed',
    });
    const health = await fetch('/api/health').then((res) => res.json()).catch(() => ({}));
    const copied = await copyTextWithFallback(pilotReport({
      roomMode: mode, faceVideoActive: rtc.faceCameraActive, screenShareActive: !!presenter,
      health, userAgent, relayPolicy: policy, roomPeerCount: peers.length,
      companionPaired: !!activeCompanion, deckPageCount: rtc.deck.length,
      liveDeskActive: !!(rtc.liveDesk || rtc.remoteLiveDesk), peers: peersInfo,
    }));
    setCopyReportStatus(copied ? 'Report copied' : 'Clipboard unavailable');
  };

  const handleWakeProbe = useCallback(() => {
    setSignalingError(null);
    const sent = clientRef.current?.sendWakeProbe();
    if (!sent) {
      setSignalingError('Signaling socket is not open yet.');
    }
  }, []);

  const handleOpenSyntheticPreview = useCallback(() => {
    setActionError(null);
    const previewUrl = createSyntheticInviteUrl(locationState.origin);
    navigateTo(previewUrl);
  }, [locationState.origin, navigateTo]);

  const handleBackToLanding = useCallback(() => {
    setActionError(null);
    navigateTo('/');
  }, [navigateTo]);

  const handleCopyInvite = useCallback(async () => {
    // Copy host's in-memory invite URL when in an active room, or current href on invite preview.
    const urlToCopy = activeSession?.inviteUrl ?? window.location.href;
    const copied = await copyTextWithFallback(urlToCopy);
    if (copied) {
      setCopyStatus('copied');
    } else {
      setCopyStatus('denied');
      setShowPermissionHelp(true);
    }
  }, [activeSession]);

  return (
    <div className="page-shell" data-mode={activeSession ? mode : undefined}>
      <header className="top-bar">
        <div className="brand">
          <ModeIcon path="M4 21V3h10a6 6 0 010 12H9V8h5M9 19h11"/>
          <span className="brand-name">Platform Lounge</span>

        </div>
        <div className="theme-control">
          {!activeSession && !isRoomPath && !pendingGuestKnock && !isPairPath &&
            <button className="vault-link" onClick={() => document.getElementById('saved-decks-heading')?.scrollIntoView()}>Offline Vault ({vaultCount})</button>}
          <div className="theme-icon"><ModeIcon path="M20 14A9 9 0 0110 3a9 9 0 1010 11Z"/>
          <label className="theme-label" htmlFor="theme-select">
            Theme
          </label>
          <select
            id="theme-select"
            className="theme-select"
            aria-label="Color theme"
            value={themePreference}
            onChange={(e) => setTheme(e.target.value as ThemePreference)}
            data-testid="theme-selector"
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select></div>
          <div className="identity"><Profile name={profileName} theme={themePreference} choose={setTheme}
            reset={() => { setVaultCount(0); setVaultVersion(v => v+1); }}
            save={name => { setProfileName(name); setHostNickname(name || 'Host'); setGuestNickname(name); setJoinCodeNickname(name); }}/>
            {!activeSession && !isRoomPath && !pendingGuestKnock && !isPairPath && (<input
                  id="host-nickname"
                  type="text"
                  aria-label="Your display name"
                  maxLength={32}
                  value={hostNickname}
                  onChange={(e) => setHostNickname(e.target.value)}
                  placeholder="Host"
                  data-testid="host-nickname-input"
                />)}
          </div>
        </div>
      </header>

      <main className="main-content">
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

        {!bannerDismissed && inAppDetection.isInApp && (
          <InAppBrowserBanner
            detection={inAppDetection}
            copyLabel={
              isPairPath
                ? 'Copy pairing link'
                : isRoomPath || activeSession?.inviteUrl
                  ? 'Copy invite'
                  : 'Copy page link'
            }
            copyStatus={copyStatus}
            onCopyInvite={() => {
              void handleCopyInvite();
            }}
            onContinueAnyway={() => setBannerDismissed(true)}
          />
        )}

        {isPairPath ? (
          <Suspense
            fallback={
              <section className="card">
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
        ) : activeSession ? (
          <section
            className="card room-studio-card"
            aria-labelledby="live-room-heading"
            data-testid="live-room-view"
          >
            <div className="room-header">
              <div>
                <p className="eyebrow">
                  {mode === 'call'
                    ? 'Live video call'
                    : mode === 'hangout'
                      ? 'Live hangout lounge'
                      : 'Live study room'}
                </p>
                <h1 id="live-room-heading" className="hero-title">
                  Room{' '}
                  <span className="room-code" data-testid="live-room-code">
                    {activeSession.roomCode}
                  </span>
                </h1>
              </div>
              <button className="copy-key" aria-label="Copy room code" onClick={() => trigger('copy-code-button')}>⧉</button>
              {mode !== 'call' && <div className="segments mode-switch">
                {(['study','hangout'] as const).map(m => <button key={m} disabled={activeSession.role !== 'host' || connectionState !== 'connected'}
                  aria-pressed={m === mode} onClick={() => clientRef.current?.setRoomState({ type:'room-mode-set',mode:m })}>
                  {m === 'study' ? 'StudyLounge' : 'Hangout'}</button>)}
              </div>}
              {mode === 'study' && <button className="timer-key" onClick={() => {
                setSideRailOpen(true); setTimerOpen(true); requestAnimationFrame(() => jump('[data-testid=study-timer-panel]'));
              }}><ClockPill timer={rtc.studyTimer}/></button>}
              <div className="canvas-meta-badges">
                <small>{peers.length} connected</small>
                {roomLocked && (
                  <span className="badge badge-warning" data-testid="room-locked-badge">
                    Room locked
                  </span>
                )}
                <span
                  className={`badge ${
                    connectionState === 'connected' ? 'badge-success' : 'badge-neutral'
                  }`}
                  data-testid="connection-status"
                >
                  {connectionState === 'connected'
                    ? 'Connected'
                    : connectionState === 'reconnecting'
                      ? 'Reconnecting…'
                      : connectionState === 'connecting'
                        ? 'Connecting…'
                        : 'Disconnected'}
                </span>
              </div>
              {mode === 'study' && <div className="utilities">
                {activeSession.role === 'host' && <button className="btn btn-secondary btn-compact" onClick={() => trigger('room-lock-toggle')}>{roomLocked ? 'Unlock' : 'Lock'}</button>}
                <button className="btn btn-secondary btn-compact" disabled={!rtc.deck.length} onClick={() => trigger('save-deck-vault-button')}>Save to Vault</button>
                <button className="btn btn-primary btn-compact" disabled={!rtc.deck.length} onClick={() => trigger('open-pdf-preview-button')}>Export PDF</button>
              </div>}
            </div>

            <div className="action-row">
              {activeSession.role === 'host' ? (
                <>
                  <button className="btn btn-secondary" disabled={connectionState !== 'connected'}
                    onClick={() => clientRef.current?.setRoomState({
                      type: 'room-mode-set', mode: mode === 'study' ? 'hangout' : 'study',
                    })}>Switch to {mode === 'study' ? 'Hangout' : 'Study Mode'}</button>
                  {mode !== 'call' && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact"
                      disabled={connectionState !== 'connected'}
                      onClick={() =>
                        clientRef.current?.setRoomState({ type: 'room-mode-set', mode: 'call' })
                      }
                      data-testid="switch-to-call-button"
                    >
                      Switch to Video Call
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn btn-compact ${roomLocked ? 'btn-primary' : 'btn-secondary'}`}
                    disabled={connectionState !== 'connected'}
                    onClick={() => clientRef.current?.setRoomLock(!roomLocked)}
                    data-testid="room-lock-toggle"
                  >
                    {roomLocked ? 'Unlock room' : 'Lock room'}
                  </button>
                </>
              ) : null}
              <span data-testid="room-mode" className="badge badge-neutral">
                {mode === 'call'
                  ? 'Video Call'
                  : mode === 'hangout'
                    ? 'Hangout Lounge'
                    : 'Study Room'}
              </span>
              {activeSession.role === 'host' ? (
                <label>Relay policy{' '}
                  <select data-testid="relay-policy" value={policy} disabled={connectionState !== 'connected'}
                    onChange={(e) => clientRef.current?.setRelayPolicy(
                      e.target.value === 'direct-only' ? 'direct-only' : 'auto'
                    )}>
                    <option value="auto">Auto (Recommended)</option>
                    <option value="direct-only">Direct only (Zero relay)</option>
                  </select>
                </label>
              ) : <span>Relay policy</span>}
              <span data-testid="active-policy">{policy === 'auto' ? 'Auto' : 'Direct only'}</span>
            </div>
            <p className="muted-text">Auto can request a relay when a direct link fails. Direct only blocks new grants and renewals. Existing grants may last until expiry.</p>

            {connectionState !== 'connected' && connectionState !== 'connecting' && (
              <div className="feedback" role="status" data-testid="connection-recovery">
                <p>
                  The room connection dropped. Your pages, drafts and ink are kept in this tab.
                  Cameras stay off until you start them, and your microphone stays{' '}
                  {rtc.isMuted ? 'muted' : 'as you set it'}.
                </p>
                {connectionState === 'disconnected' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-compact"
                    onClick={() => {
                      setSignalingError(null);
                      clientRef.current?.reconnectNow();
                    }}
                    data-testid="reconnect-button"
                  >
                    Reconnect
                  </button>
                )}
              </div>
            )}

            <p className="lead-text">
              Signed in as <strong>{activeSession.nickname}</strong> (
              {activeSession.role === 'host' ? 'Host' : 'Participant'}). You joined with your camera off and
              microphone muted.
            </p>

            {activeSession.role === 'host' && pendingHostKnocks.length > 0 && (
              <div className="knock-host-stack" role="region" aria-label="Pending join requests" data-testid="host-knock-banner">
                {pendingHostKnocks.map((req) => (
                  <div key={req.knockId} className="knock-host-row" data-testid={`knock-request-${req.knockId}`}>
                    <span>
                      <strong>{req.displayName}</strong> wants to join with room code
                    </span>
                    <div className="action-row" style={{ margin: 0 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-compact"
                        onClick={() => handleKnockDecision(req.knockId, 'approve')}
                        data-testid="knock-approve-button"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-compact"
                        onClick={() => handleKnockDecision(req.knockId, 'deny')}
                        data-testid="knock-deny-button"
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="action-row" style={{ marginBottom: '1rem' }}>
              {activeSession.inviteUrl && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    void handleCopyInvite();
                  }}
                  data-testid="live-copy-invite"
                >
                  {copyStatus === 'copied' ? 'Invite copied' : 'Copy invite'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  void handleCopyRoomCode();
                }}
                data-testid="copy-code-button"
              >
                {codeCopyStatus === 'copied'
                  ? `Code ${activeSession.roomCode} copied`
                  : `Copy code (${activeSession.roomCode})`}
              </button>
            </div>

            {copyStatus === 'copied' && (
              <p className="feedback feedback-success" role="status" data-testid="copy-feedback">
                Invite link copied (including the secret fragment). Share it with up to 3 friends.
              </p>
            )}

            {copyStatus === 'denied' && (
              <div className="feedback feedback-error" role="alert" data-testid="permission-error">
                <strong>Clipboard access was blocked by this browser.</strong> Open this page in
                Chrome or Safari to copy invite links.
              </div>
            )}

            <div className={`room-studio-layout ${sideRailOpen ? 'with-rail' : 'rail-collapsed'}`}>
              <div className="room-primary-stage">
                {mode !== 'call' && <Filmstrip mode={mode}>
                    <StudyVideoStrip
                      hangout={mode === 'hangout'}
                      activePeerId={activeSession.peerId}
                      peers={peers}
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
                      localMuted={rtc.isMuted && !rtc.pushToTalkActive}
                      speakingByPeer={speakingByPeer}
                      raisedHands={rtc.raisedHands}
                      routes={rtc.routes}
                      peerVolumes={peerVolumes}
                      peerLocalMuted={peerLocalMuted}
                      onToggleCamera={() => {
                        void rtc.toggleFaceCamera();
                      }}
                      onFlipCamera={() => {
                        void rtc.flipCamera();
                      }}
                      onToggleMirror={rtc.toggleSelfMirror}
                      onSelectCamera={(id) => {
                        void rtc.selectVideoInput(id);
                      }}
                      onPeerVolumeChange={handlePeerVolumeChange}
                      onPeerLocalMuteToggle={handlePeerLocalMuteToggle}
                    />
                </Filmstrip>}
                {mode === 'call' && (
                  <Suspense
                    fallback={
                      <section className="card">
                        <p className="muted-text">Loading video call…</p>
                      </section>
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
                )}
                {mode === 'hangout' && (
                  <Suspense
                    fallback={
                      <section className="card">
                        <p className="muted-text">Loading hangout lounge…</p>
                      </section>
                    }
                  >
                    <HangoutWorkspace
                      me={activeSession.peerId}
                      isHost={activeSession.role === 'host'}
                      peers={peers}
                      links={rtc.links}
                      states={rtc.peerStates}
                      presenter={presenter}
                      speakingByPeer={speakingByPeer}
                      voiceMasterVolume={voiceMasterVolume}
                      onVoiceMasterVolumeChange={setVoiceMasterVolume}
                      claim={claim}
                      connected={connectionState === 'connected'}

                    />
                  </Suspense>
                )}
                {mode === 'study' && (
                  <>
                    <div className="action-row" style={{ marginBottom: '0.5rem' }}>
                      <button
                        type="button"
                        className={`btn btn-compact ${studyScreen.isLocalSharing ? 'btn-danger' : 'btn-secondary'}`}
                        disabled={
                          !studyScreen.isLocalSharing &&
                          (!studyScreen.supported ||
                            Boolean(presenter) ||
                            studyScreen.busy ||
                            connectionState !== 'connected')
                        }
                        onClick={() => {
                          if (studyScreen.isLocalSharing) {
                            studyScreen.stopScreenShare(true);
                          } else {
                            void studyScreen.startScreenShare();
                          }
                        }}
                        data-testid="study-screen-share-button"
                      >
                        {studyScreen.isLocalSharing ? 'Stop sharing' : 'Share screen / tab'}
                      </button>
                      {!studyScreen.supported && (
                        <span className="muted-text" style={{ fontSize: '0.82rem' }}>
                          Screen sharing requires a supported desktop browser.
                        </span>
                      )}
                    </div>
                    <div className="segments stage-tabs">
                      <button onClick={() => {setStudyStageTab('deck'); jump('.study-canvas-panel');}}>Deck ({rtc.deck.length})</button>
                      <button disabled={!studyScreen.isAnyoneSharing} onClick={() => setStudyStageTab('screen')}>Shared Screen</button>
                      <button onClick={() => jump('[data-testid=live-desk-panel]')}>Live Desk</button>
                      <button onClick={() => trigger('pick-page-button')}>+ Add page</button>
                    </div>
                    {studyScreen.error && (
                      <p role="status" className="muted-text" style={{ marginBottom: '0.5rem' }}>
                        {studyScreen.error}
                      </p>
                    )}
                    {studyScreen.isAnyoneSharing && (
                      <StudyScreenStage
                        presenterName={
                          peers.find((p) => p.peerId === presenter)?.nickname ?? 'Classmate'
                        }
                        isLocalPresenter={presenter === activeSession.peerId}
                        stream={studyScreen.activeStream}
                        tabAudioStream={studyScreen.remoteTabAudioStream}
                        contentHint={studyScreen.contentHint}
                        onContentHintChange={studyScreen.setContentHint}
                        onStopSharing={() => studyScreen.stopScreenShare(true)}
                        hasDeckPages={rtc.deck.length > 0}
                        activeTab={studyStageTab}
                        onTabChange={setStudyStageTab}
                      />
                    )}

                  </>
                )}
                <RoomMediaPanel voiceOnly={mode !== 'study'}
                  activePeerId={activeSession.peerId}
                  isHost={activeSession.role === 'host'}
                  peers={peers}
                  rtcState={rtc.overallRtcState}
                  isMuted={rtc.isMuted}
                  micGranted={rtc.micGranted}
                  micError={rtc.micError}
                  pushToTalkActive={rtc.pushToTalkActive}
                  audioInputDevices={rtc.audioInputDevices}
                  selectedMicId={rtc.selectedMicId}
                  onSelectAudioInput={(deviceId) => {
                    void rtc.selectAudioInput(deviceId);
                  }}
                  peerVolumes={effectivePeerVolumes}
                  peerLocalMuted={peerLocalMuted}
                  onPeerVolumeChange={handlePeerVolumeChange}
                  onPeerLocalMuteToggle={handlePeerLocalMuteToggle}
                  hasOpenDataChannel={rtc.hasOpenDataChannel}
                  remoteStreams={rtc.remoteStreams}
                  onToggleMic={() => {
                    void rtc.toggleMic();
                  }}
                  outboundTransfers={rtc.outboundTransfers}
                  transferError={rtc.transferError}
                  deck={rtc.deck}
                  viewedPageId={rtc.viewedPageId}
                  presenterPageId={rtc.presenterPageId}
                  onPublishPages={rtc.publishPages}
                  onSelectPage={rtc.selectPage}
                  onMovePage={rtc.movePage}
                  onRemovePage={rtc.removePage}
                  onCloseDeck={rtc.closeDeck}
                  onRequestMissingPage={rtc.requestMissingPage}
                  onRetryTransfer={(key, peerId) => {
                    void rtc.retryTransfer(key, peerId);
                  }}
                  drafts={drafts}
                  onDraftsChange={setDrafts}
                  activeSharedPage={rtc.activeSharedPage}
                  inkStrokes={rtc.inkStrokes}
                  remotePointers={rtc.remotePointers}
                  blindRound={rtc.blindRound}
                  blindLocalDraft={rtc.blindLocalDraft}
                  isInkLocked={rtc.isInkLocked}
                  pageSummary={rtc.pageSummary}
                  canvasTool={canvasTool}
                  onCanvasToolChange={setCanvasTool}
                  vaultForbiddenTokens={vaultForbiddenTokens}
                  onCommitStroke={rtc.commitLocalStroke}
                  onUndoStroke={rtc.undoLocalStroke}
                  onPointerMove={rtc.sendLocalPointer}
                  onPointerClear={rtc.clearLocalPointer}
                  onStartBlindRound={rtc.startBlindRound}
                  onUpdateBlindLocalDraft={rtc.updateBlindLocalDraft}
                  onLockBlindStatus={rtc.lockBlindStatus}
                  onRevealBlindRound={rtc.revealBlindRound}
                  onEndBlindRound={rtc.endBlindRound}
                  onUpdatePageSummary={rtc.updatePageSummary}
                />

                {mode === 'study' && (
                  <LiveDeskPanel
                    live={rtc.liveDesk}
                    notice={rtc.liveNotice}
                    remote={rtc.remoteLiveDesk}
                    remoteStream={rtc.remoteLiveStream}
                    canStart={connectionState === 'connected' && rtc.hasOpenDataChannel}
                    onStart={rtc.startLiveDesk}
                    onStop={rtc.stopLiveDesk}
                  />
                )}
              </div>

              {sideRailOpen && (
                <aside className="room-side-rail" aria-label="Room tools and roster" data-testid="room-side-rail">
                  <div className="segments inspector">
                    {mode === 'study' && <button onClick={() => jump('.companion-panel')}>Phone</button>}
                    <button onClick={() => jump('.roster-box')}>People ({peers.length})</button>
                    <button onClick={() => jump('.signaling-panel')}>Info</button>
                  </div>
                  {timerOpen && (
                    <StudyTimer
                      isHost={activeSession.role === 'host'}
                      timer={rtc.studyTimer}
                      onSelectPreset={rtc.selectTimerPreset}
                      onStart={rtc.startStudyTimer}
                      onPause={rtc.pauseStudyTimer}
                      onReset={rtc.resetStudyTimer}
                    />
                  )}

                  {mode === 'study' && (
                    <OwnerCompanionPanel
                      roomCode={activeSession.roomCode}
                      sessionToken={activeSession.sessionToken}
                      activeCompanion={activeCompanion}
                      activeSharedPage={rtc.activeSharedPage}
                      inkStrokes={rtc.inkStrokes}
                      inkLocked={rtc.isInkLocked}
                      onRevokeCompanion={handleRevokeCompanion}
                      onDraftReceived={(draft) => setDrafts((prev) => receiveDraft(prev, draft))}
                      liveSource={rtc.liveDesk?.source ?? null}
                      canGoLive={connectionState === 'connected' && rtc.hasOpenDataChannel}
                      onStartLiveDesk={rtc.startLiveDesk}
                      onStopLiveDesk={rtc.stopLiveDesk}
                      onLiveDeskRotation={rtc.setLiveDeskRotation}
                      onRelayCompanionStroke={rtc.relayCompanionStroke}
                      onRelayCompanionUndo={rtc.relayCompanionUndo}
                      onRelayCompanionPointer={rtc.relayCompanionPointer}
                    />
                  )}

                  <section className="roster-box" aria-labelledby="roster-heading">
                    <div className="roster-header">
                      <h2 id="roster-heading" className="section-title">
                        Connected roster ({peers.length}/4)
                      </h2>
                    </div>
                    {rtc.roomLocal && <div data-testid="room-local"><RouteBadge route="likely-local" /></div>}
                    <ul className="roster-list" data-testid="roster-list">
                      {peers.map((peer) => {
                        const isSpeaking = Boolean(speakingByPeer[peer.peerId]);
                        const isRaised = Boolean(rtc.raisedHands[peer.peerId]);
                        return (
                          <li
                            key={peer.peerId}
                            className={`roster-item${isSpeaking ? ' speaking-active' : ''}`}
                            data-testid={`roster-peer-${peer.role}`}
                            data-peer-id={peer.peerId}
                          >
                            <span className="roster-name">
                              {peer.nickname}
                              {peer.peerId === activeSession.peerId ? ' (You)' : (
                                <span className="friend-link" data-testid="friend-link"
                                  data-state={rtc.peerStates[peer.peerId] ?? 'connecting'}>
                                  {rtc.peerStates[peer.peerId] ?? 'connecting'}
                                  <RouteBadge route={rtc.peerStates[peer.peerId] === 'connected'
                                    ? rtc.routes[peer.peerId] : undefined} />
                                  <RelayStatus
                                    state={rtc.peerStates[peer.peerId] ?? 'connecting'}
                                    route={rtc.routes[peer.peerId]}
                                    notice={rtc.relayNotices[peer.peerId] ?? null}
                                    onRetryDirect={() => rtc.retryDirect(peer.peerId)}
                                  />
                                </span>
                              )}
                            </span>
                            <div className="roster-badges">
                              {isSpeaking && (
                                <span className="badge badge-success" data-testid="speaking-badge">
                                  Speaking
                                </span>
                              )}
                              {isRaised && (
                                <span className="badge badge-warning" data-testid="raised-hand-badge">
                                  Hand raised
                                </span>
                              )}
                              <span
                                className={`badge ${
                                  peer.role === 'host' ? 'badge-primary' : 'badge-neutral'
                                }`}
                              >
                                {peer.role === 'host' ? 'Host' : 'Participant'}
                              </span>
                              {activeSession.role === 'host' && peer.peerId !== activeSession.peerId && (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-compact"
                                  disabled={connectionState !== 'connected'}
                                  onClick={() => clientRef.current?.kickPeer(peer.peerId)}
                                  data-testid="kick-peer-button"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>

                  <section
                    className="signaling-panel"
                    aria-labelledby="signaling-heading"
                    data-testid="signaling-panel"
                  >
                    <div className="signaling-header">
                      <h2 id="signaling-heading" className="section-title">
                        Signaling status
                      </h2>
                      <button
                        type="button"
                        className="btn btn-secondary btn-compact"
                        onClick={handleWakeProbe}
                        disabled={connectionState !== 'connected'}
                        data-testid="wake-probe-button"
                      >
                        Check wake / signaling
                      </button>
                    </div>
                    <dl className="signaling-meta">
                      <div>
                        <dt>DO instance</dt>
                        <dd data-testid="do-instance-id">{doInstanceId ?? '—'}</dd>
                      </div>
                      <div>
                        <dt>Roster count</dt>
                        <dd data-testid="signaling-roster-count">
                          {lastWakeInfo ? lastWakeInfo.rosterCount : peers.length}
                        </dd>
                      </div>
                      {lastWakeInfo && (
                        <div>
                          <dt>Last wake check</dt>
                          <dd data-testid="wake-check-time">{lastWakeInfo.checkedAt}</dd>
                        </div>
                      )}
                    </dl>
                  </section>
                </aside>
              )}
            </div>

            {signalingError && (
              <div className="feedback feedback-error" role="alert" data-testid="signaling-error">
                {signalingError}
              </div>
            )}

            <nav className="room-control-dock" aria-label="Room controls" data-testid="room-control-dock">
              <button className="btn btn-secondary btn-compact" aria-pressed={!rtc.isMuted} onClick={() => void rtc.toggleMic()}>{rtc.isMuted ? 'Mic' : 'Mute'}</button>
              <button className="btn btn-secondary btn-compact" aria-pressed={rtc.faceCameraActive} disabled={rtc.faceCameraBusy} onClick={() => void rtc.toggleFaceCamera()}>Camera</button>
              {mode === 'study' && <button className="btn btn-secondary btn-compact" onClick={() => {
                setSideRailOpen(true); requestAnimationFrame(() => activeCompanion ? jump('.companion-panel') : trigger('pair-phone-button'));
              }}>Phone QR</button>}
              <button
                type="button"
                className={`btn btn-compact ${rtc.isHandRaised ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={rtc.isHandRaised}
                onClick={rtc.toggleRaiseHand}
                data-testid="raise-hand-button"
              >
                {rtc.isHandRaised ? 'Lower hand (H)' : 'Raise hand (H)'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                aria-pressed={timerOpen}
                onClick={() => {
                  setSideRailOpen(true);
                  setTimerOpen((prev) => !prev);
                }}
                data-testid="toggle-timer-button"
              >
                {timerOpen ? 'Hide timer' : 'Focus timer'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                aria-expanded={sideRailOpen}
                onClick={() => setSideRailOpen((prev) => !prev)}
                data-testid="toggle-side-rail"
              >
                {sideRailOpen ? 'Hide side rail' : 'Show side rail'}
              </button>
              {rtc.micGranted && rtc.isMuted && (
                <span className="muted-text dock-ptt-hint">Hold Space to talk</span>
              )}
              {mode === 'study' && (
                <button
                  type="button"
                  className={`btn btn-compact ${studyScreen.isLocalSharing ? 'btn-danger' : 'btn-secondary'}`}
                  disabled={
                    !studyScreen.isLocalSharing &&
                    (!studyScreen.supported ||
                      Boolean(presenter) ||
                      studyScreen.busy ||
                      connectionState !== 'connected')
                  }
                  onClick={() => {
                    if (studyScreen.isLocalSharing) {
                      studyScreen.stopScreenShare(true);
                    } else {
                      void studyScreen.startScreenShare();
                    }
                  }}
                  data-testid="dock-study-screen-share"
                >
                  {studyScreen.isLocalSharing ? 'Stop sharing' : 'Share screen'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={handleLeaveRoom}
                data-testid="leave-room-button"
              >
                Leave room
              </button>
            </nav>
          </section>
        ) : pendingGuestKnock ? (
          <section
            className="card"
            aria-labelledby="knock-waiting-heading"
            data-testid="knock-waiting-screen"
          >
            <span className="room-code pulse">{pendingGuestKnock.roomCode}</span>
            <h1 id="knock-waiting-heading">Asking to join {previewMode === 'call' ? 'PrivateTime' : previewMode === 'study' ? 'StudyLounge' : previewMode === 'hangout' ? 'Hangout' : 'room'}</h1>
            <p>Waiting for the host to approve your request.</p>
            <p className="reassure">Joining as {pendingGuestKnock.displayName} • Mic muted • Camera off</p>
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
        ) : !isRoomPath ? (
          <>
            {knockOutcome && (
              <div className="feedback feedback-error kicked-banner" role="alert" data-testid="knock-outcome-notice">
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
            <section className="card" aria-labelledby="landing-heading" data-testid="landing-view">
              <h1 className="sr-only" id="landing-heading">Common Lounge</h1>
              {actionError && <div role="alert" data-testid="action-error">{actionError}</div>}
              <div className="modes"><article><ModeIcon path="M3 6h12v12H3z M15 10l6-3v10l-6-3"/><div><h2>PrivateTime</h2><p>Face-to-face video calls.</p></div><button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!!busyAction}
                  onClick={() => void handleStartStudyRoom('call')}
                  data-testid="start-call-button"
                >
                  Start video call
                </button></article>
<article><ModeIcon path="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/><div><h2>StudyLounge</h2><p>Shared canvas, scanner and focus timer.</p></div><button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyAction !== null}
                  onClick={() => {
                    void handleStartStudyRoom();
                  }}
                  data-testid="start-room-button"
                >
                  {busyAction === 'create' ? 'Starting room…' : 'Start study room'}
                </button></article>
<article><ModeIcon path="M3 4h18v16H3z M10 9l5 3-5 3z"/><div><h2>Hangout</h2><p>Watch together, share a screen and chat.</p></div><button className="btn btn-secondary" disabled={!!busyAction}
                  onClick={() => void handleStartStudyRoom('hangout')} data-testid="start-hangout-button">
                  Start hangout lounge
                </button></article></div>
                        </section>
            <section
              className="card"
              aria-labelledby="join-by-code-heading"
              data-testid="join-by-code-card"
            >
              <h2 id="join-by-code-heading" className="sr-only">Join with room code</h2>
              <div className="join-code-grid">
                <div className="field-group">
                  <label htmlFor="join-code-input" className="field-label">
                    Room code or invite link
                  </label>
                  <input
                    id="join-code-input"
                    type="text"
                    className="text-input"
                    value={joinCodeInput}
                    onChange={(e) => {
                      setJoinCodeInput(e.target.value);
                      if (joinCodeError) setJoinCodeError(null);
                    }}
                    placeholder="Room code or invite link" onKeyDown={e => { if(e.key === "Enter" && !busyAction) void handleJoinByCodeSubmit(); }}
                    data-testid="join-code-input"
                  />
                </div>
                <div className="field-group">
                  <label htmlFor="join-code-nickname" className="field-label">
                    Your display name
                  </label>
                  <input
                    id="join-code-nickname"
                    type="text"
                    className="text-input"
                    maxLength={32}
                    value={joinCodeNickname}
                    onChange={(e) => {
                      setJoinCodeNickname(e.target.value);
                      if (joinCodeError) setJoinCodeError(null);
                    }}
                    placeholder="Your name"
                    data-testid="join-code-nickname-input"
                  />
                </div>
              </div>
              {joinCodeError && (
                <div className="feedback feedback-error" role="alert" data-testid="join-code-error">
                  {joinCodeError}
                </div>
              )}
              <div className="action-row">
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
            </section>
            <VaultSection key={vaultVersion} onCount={setVaultCount} />
            <div className="landing-footer"><button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleOpenSyntheticPreview}
                  data-testid="preview-invite-action"
                >
                  Preview guest invite link
                </button></div>
          </>
        ) : parsedInvite?.ok ? (
          <section
            className="card"
            aria-labelledby="invite-heading"
            data-testid="invite-preview-view"
          >
            <div className="room-header">
              <div>
                <p className="eyebrow">Guest invite</p>
                {previewMode && <span className="badge badge-neutral" data-testid="invite-mode">
                  {previewMode === 'call'
                    ? 'Video Call'
                    : previewMode === 'hangout'
                      ? 'Hangout Lounge'
                      : 'Study Room'}
                </span>}
                <h1 id="invite-heading" className="hero-title">
                  Room{' '}
                  <span className="room-code" data-testid="room-code">
                    {parsedInvite.roomCode}
                  </span>
                </h1>
              </div>
              <span className="reassure">Mic muted  Camera off</span>
            </div>

            <p className="lead-text">
              Your invite secret stays in your browser&apos;s URL fragment until you join, then is
              removed from browser history automatically.
            </p>

            <details className="privacy-box" aria-labelledby="privacy-notice-heading">
              <summary id="privacy-notice-heading">Before you join — privacy notice</summary>
              <ul className="privacy-list">
                <li>
                  <strong>Direct connection visibility:</strong> Calls connect directly
                  between devices when possible, which exposes your network IP address to other
                  participants (or a relay server when direct routes are unavailable).
                </li>
                <li>
                  <strong>No server storage:</strong> Voice, video, chat, reactions, shared screens and study
                  pages are never stored or recorded on our servers.
                </li>
                <li>
                  <strong>Local downloads persist:</strong> Any notes or PDFs you choose to save
                  remain on your device until you delete them.
                </li>
                <li>
                  <strong>Muted by default:</strong> Microphone and camera stay off on entry and
                  are never requested on page load.
                </li>
              </ul>
            </details>
            <p className="muted-text">Zero server storage • Direct P2P</p>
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
                  if (actionError) {
                    setActionError(null);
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
                Full invite link copied (including the secret fragment). Paste it into Chrome or
                Safari if needed.
              </p>
            )}

            {copyStatus === 'denied' && (
              <div className="feedback feedback-error" role="alert" data-testid="permission-error">
                <strong>Clipboard access was blocked by this browser.</strong> You can still copy
                the full invite URL directly from your browser&apos;s address bar, or open this page
                in Chrome or Safari.
              </div>
            )}

            <div className="card-footer">
              <button type="button" className="link-button" onClick={handleBackToLanding}>
                Back to start screen
              </button>
            </div>
          </section>
        ) : (
          <section
            className="card"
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
                Return to start screen
              </button>
            </div>
          </section>
        )}

        <section className="help-card" aria-labelledby="permission-help-heading">
          <div className="help-header">
            <h2 id="permission-help-heading" className="section-title">
              Browser &amp; permission help
            </h2>
            <button
              type="button"
              className="link-button"
              aria-expanded={showPermissionHelp}
              onClick={() => setShowPermissionHelp((prev) => !prev)}
              data-testid="toggle-permission-help"
            >
              {showPermissionHelp ? 'Hide details' : 'Having trouble?'}
            </button>
          </div>
          {showPermissionHelp ? (
            <div className="help-body" data-testid="permission-help-content">
              {activeSession && <div className="action-row">
                <button type="button" className="btn btn-secondary" onClick={copyReport}>
                  Copy pilot debug report
                </button>
                <span role="status">{copyReportStatus}</span>
              </div>}
              <p>
                Even if no in-app browser banner appeared, some messaging apps restrict clipboard,
                microphone, or camera permissions.
              </p>
              <ul>
                <li>Copy the invite URL from the address bar and open it in Chrome or Safari.</li>
                <li>
                  If a permission prompt is later denied, tap the lock or site-settings icon next to
                  the address bar to allow access when you are ready to join.
                </li>
                <li>
                  Platform Lounge never asks for microphone or camera access automatically on page
                  load.
                </li>
              </ul>
              <div className="shortcut-help" data-testid="keyboard-shortcuts-help">
                <h3 className="section-title">Keyboard shortcuts (in room)</h3>
                <ul className="shortcut-list">
                  <li>
                    <kbd>M</kbd> Toggle microphone mute / unmute
                  </li>
                  <li>
                    <kbd>Space</kbd> Hold while muted for Push-to-Talk (after mic permission)
                  </li>
                  <li>
                    <kbd>H</kbd> Raise / lower hand
                  </li>
                  <li>
                    <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> Switch Study Canvas tool (Pointer / Pen / Highlighter)
                  </li>
                  <li>
                    <kbd>Ctrl+Z</kbd> / <kbd>Cmd+Z</kbd> Undo latest stroke in Study Mode
                  </li>
                  <li>
                    <kbd>←</kbd> / <kbd>→</kbd> Previous / Next page in a multi-page Study Deck
                  </li>
                </ul>
              </div>
            </div>
          ) : (
            <p className="help-summary">
              Opening this page never requests microphone or camera permissions. If your browser
              blocks clipboard or future call permissions, open the invite link directly in Chrome
              or Safari.
            </p>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;

function ClockPill({timer}: {timer: StudyTimerState}) {
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    if (timer.status !== 'running') return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timer.status]);
  return <>{formatTimerDisplay(computeTimerRemainingMs(timer, now))} • {timer.phaseLabel}</>;
}
