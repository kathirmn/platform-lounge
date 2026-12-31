import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PhoneCameraController,
  captureStillFromCamera, renderApprovedDerivative, FULL_CROP,
  sanitizeAndNormalizeImage,
  type CameraTrackLike,
} from '@platform-lounge/camera';
import { LIVE_DESK_NOTE } from '../desk-camera/LiveDeskPanel';
import {
  INK_PROTOCOL_VERSION,
  MAX_DECK_PAGES,
  parseCompanionSketchMessage,
  type InkStroke,
  type SharedPageMeta,
} from '@platform-lounge/ink';
import {
  parsePairingUrl,
  scrubInviteFragment,
  type CameraSettingsSnapshot,
  type CompanionMode,
  type CompanionRedeemResponse,
  type CompanionStateMessage,
} from '@platform-lounge/protocol';
import { CompanionLinkBadge, CompanionLinkDetails } from './CompanionLinkStatus';
import { RouteBadge } from '../room/RouteBadge';
import { previewConstraints, type Route, CompanionPeerConnection, type CompanionDiagnostics, type PeerConnectionState, type RelayNotice } from '@platform-lounge/rtc';
import { PageTransferSession } from '@platform-lounge/transfer';
import { StudyCanvas } from '../canvas/StudyCanvas';
import {
  ApiError,
  SignalingClient,
  redeemCompanionPairing,
} from '../signaling/client';

interface CompanionViewProps {
  readonly currentHref: string;
  readonly currentOrigin: string;
  readonly onExit: () => void;
}

type CompanionStage =
  | 'invalid'
  | 'redeeming'
  | 'consent'
  | 'active'
  | 'revoked'
  | 'error';

/** Video only. This view never asks for a microphone. */
async function openRearCamera(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, ...previewConstraints(720) },
      audio: false,
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name !== 'OverconstrainedError' && name !== 'TypeError') throw err;
    return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
}

function cameraErrorText(err: unknown): string {
  const name = err instanceof Error ? err.name : 'PermissionError';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera permission was blocked. If you opened this inside an in-app browser, open it in Chrome or Safari and ensure Camera permission is allowed in site and phone settings.';
  }
  if (name === 'NotFoundError') return 'No camera was found on this device.';
  return 'Could not start rear camera. Close other apps using the camera and try again.';
}

/** Remembers in this tab that pairing worked, to explain what a reload did. No secret is kept. */
const PAIRED_FLAG = 'platform-lounge-was-paired';

export function CompanionView({ currentHref, currentOrigin, onExit }: CompanionViewProps) {
  const [stage, setStage] = useState<CompanionStage>('redeeming');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [redeemed, setRedeemed] = useState<CompanionRedeemResponse | null>(null);
  const [route, setRoute] = useState<Route>('unverified');
  const [relayNotice, setRelayNotice] = useState<RelayNotice | null>(null);
  const [diagnostics, setDiagnostics] = useState<CompanionDiagnostics | null>(null);
  const [rtcState, setRtcState] = useState<PeerConnectionState>('idle');
  const [paused, setPaused] = useState(false);
  const [mode, setMode] = useState<CompanionMode>('camera');
  const [settings, setSettings] = useState<CameraSettingsSnapshot>({
    rotation: 0,
    paused: false,
    mode: 'camera',
  });
  const [lastCommandSummary, setLastCommandSummary] = useState<string | null>(null);
  const [batch, setBatch] = useState<Array<{bytes: Uint8Array; mimeType: 'image/jpeg' | 'image/png'}>>([]);
  const [capturing, setCapturing] = useState(false);
  const [boost, setBoost] = useState(false);
  const [draftStatus, setDraftStatus] = useState<string | null>(null);
  const [transferReady, setTransferReady] = useState(false);
  const [sketchPage, setSketchPage] = useState<{ meta: SharedPageMeta; objectUrl: string } | null>(
    null
  );
  const [sketchStrokes, setSketchStrokes] = useState<readonly InkStroke[]>([]);
  const [sketchInkLocked, setSketchInkLocked] = useState(false);
  const [videoTrackEnabled, setVideoTrackEnabled] = useState(false);
  const [pauseReason, setPauseReason] = useState<string | null>(null);
  const [linkLost, setLinkLost] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoTrackRef = useRef<MediaStreamTrack | null>(null);
  const controllerRef = useRef<PhoneCameraController | null>(null);
  const pcRef = useRef<CompanionPeerConnection | null>(null);
  const clientRef = useRef<SignalingClient | null>(null);
  const controlChannelRef = useRef<RTCDataChannel | null>(null);
  const transferSessionRef = useRef<PageTransferSession | null>(null);
  const activeTransferIdRef = useRef<string | null>(null);
  const sketchUrlsRef = useRef<Map<string, string>>(new Map());
  const pendingSketchMetaRef = useRef<SharedPageMeta | null>(null);
  const redeemedOnceRef = useRef(false);
  const wasConnectedRef = useRef(false);

  const teardownAll = useCallback(async () => {
    // Detach first, so the closing socket is not mistaken for a lost link.
    const client = clientRef.current;
    clientRef.current = null;
    if (transferSessionRef.current) {
      if (activeTransferIdRef.current) {
        transferSessionRef.current.abortTransfer(activeTransferIdRef.current, 'companion_revoked');
        activeTransferIdRef.current = null;
      }
      transferSessionRef.current.destroy();
      transferSessionRef.current = null;
    }
    setBatch([]);
    setTransferReady(false);

    for (const url of sketchUrlsRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    sketchUrlsRef.current.clear();
    pendingSketchMetaRef.current = null;
    setSketchPage(null);
    setSketchStrokes([]);
    setMode('camera');
    setVideoTrackEnabled(false);

    if (controllerRef.current) {
      await controllerRef.current.revoke();
      controllerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors.
        }
      }
      streamRef.current = null;
    }
    videoTrackRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    pcRef.current?.close();
    pcRef.current = null;
    controlChannelRef.current = null;
    client?.leave();
  }, []);

  /** Shows the camera state here, tells the laptop and matches the capture quality to it. */
  const publishState = useCallback((stateMsg: CompanionStateMessage) => {
    setSettings(stateMsg.settings);
    setPaused(stateMsg.settings.paused);
    pcRef.current?.setLiveDesk(Boolean(stateMsg.settings.live));
    setVideoTrackEnabled(Boolean(videoTrackRef.current?.enabled));
    if (controlChannelRef.current?.readyState === 'open') {
      controlChannelRef.current.send(JSON.stringify(stateMsg));
    }
  }, []);

  const stopLive = useCallback(async () => {
    const controller = controllerRef.current;
    if (!controller) return;
    await controller.setLive(false);
    publishState(controller.getStateMessage());
  }, [publishState]);

  /** The phone's browser can end a camera at any time, for example for an incoming call. */
  const watchCamera = useCallback(
    (track: MediaStreamTrack) => {
      track.addEventListener('ended', () => {
        const controller = controllerRef.current;
        if (videoTrackRef.current !== track || !controller || controller.isRevoked()) return;
        void controller.setPaused(true).then((stateMsg) => {
          setPauseReason('Your phone stopped the camera. Tap Resume camera to open it again.');
          publishState(stateMsg);
        });
      });
    },
    [publishState]
  );

  /** Commands sent while the link was down must never run late, and the camera stays not live. */
  const handleLinkState = useCallback(
    (next: PeerConnectionState) => {
      setRtcState(next);
      const controller = controllerRef.current;
      const connected = next === 'connected';
      if (!controller || connected === wasConnectedRef.current) return;
      wasConnectedRef.current = connected;
      if (connected) publishState(controller.getStateMessage());
      else {
        controller.invalidateQueuedCommands();
        void stopLive();
      }
    },
    [publishState, stopLive]
  );

  // Redeem single-use pairing token on mount (ZERO getUserMedia calls until user clicks Allow!).
  useEffect(() => {
    if (redeemedOnceRef.current) {
      return;
    }
    redeemedOnceRef.current = true;

    const parsed = parsePairingUrl(currentHref, currentOrigin);
    if (!parsed.ok) {
      setStage('invalid');
      setErrorMessage(
        parsed.reason === 'secret_in_query'
          ? 'Pairing secrets are only allowed after the # fragment. Scan a fresh QR code from your laptop.'
          : sessionStorage.getItem(PAIRED_FLAG)
            ? 'Reloading this page unpaired the phone. On your laptop, open Phone QR and scan the new code. Pages already sent are still there.'
            : 'This pairing link is incomplete or invalid. Scan a fresh QR code from your laptop.'
      );
      return;
    }

    void (async () => {
      try {
        const result = await redeemCompanionPairing(parsed.roomCode, parsed.pairingSecret);
        sessionStorage.setItem(PAIRED_FLAG, '1');
        // Immediately scrub #pairingSecret from browser history after redemption.
        scrubInviteFragment();
        setRedeemed(result);
        setStage('consent');
      } catch (err) {
        setStage('error');
        if (err instanceof ApiError) {
          if (err.code === 'companion_already_active') {
            setErrorMessage('Another companion phone is already active in this study room.');
          } else if (err.code === 'owner_not_connected') {
            setErrorMessage('The room owner is no longer connected. Generate a new QR code.');
          } else {
            setErrorMessage('This pairing code has expired or was already used. Generate a new QR code.');
          }
        } else {
          setErrorMessage('Could not verify pairing code. Check your connection and try again.');
        }
      }
    })();
  }, [currentHref, currentOrigin]);

  // Safety: force torch OFF and pause camera when page is backgrounded.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && controllerRef.current) {
        void controllerRef.current.handleVisibilityHidden().then((stateMsg) => {
          setPauseReason(
            'Camera paused because this page went into the background. Tap Resume camera when you are ready.'
          );
          publishState(stateMsg);
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [publishState]);

  const cameraEpoch = useRef(0);
  const [policy, setPolicy] = useState<'auto' | 'direct-only'>('auto');
  // Cleanup on unmount.
  useEffect(() => {
    const close = () => {
      cameraEpoch.current++;
      void teardownAll();
    };
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [teardownAll]);

  const sendPrivateDraftToOwner = useCallback(
    async (params: {
      bytes: Uint8Array;
      mimeType: 'image/jpeg' | 'image/png';
      pageId: string;
      label: string;
    }) => {
      const session = transferSessionRef.current;
      if (!session) {
        setDraftStatus('Transfer channel not ready yet.');
        return;
      }
      const transferId = `cdraft_${Date.now()}`;
      activeTransferIdRef.current = transferId;
      setDraftStatus(`Sending private draft (${params.label})…`);
      const res = await session.sendPage({
        transferId,
        pageId: params.pageId,
        mimeType: params.mimeType,
        bytes: params.bytes,
      });
      if (activeTransferIdRef.current === transferId) {
        activeTransferIdRef.current = null;
      }
      if (res.status === 'delivered') {
        setDraftStatus('Private draft sent to your laptop for review.');
        return true;
      } else {
        setDraftStatus(`Draft transfer failed (${res.reason ?? 'interrupted'}).`);
      }
    },
    []
  );

  const handleApproveAndStartCamera = useCallback(async () => {
    if (!redeemed) {
      return;
    }
    setErrorMessage(null);

    if (!window.isSecureContext) {
      setErrorMessage('Camera access requires HTTPS. Open the pairing link via https://.');
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setErrorMessage('Camera API is unavailable in this browser. Open this link in Chrome or Safari.');
      return;
    }

    let stream: MediaStream;
    const epoch = cameraEpoch.current;
    try {
      stream = await openRearCamera();
      if (cameraEpoch.current !== epoch) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
    } catch (err) {
      setErrorMessage(cameraErrorText(err));
      return;
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
      setErrorMessage('Browser did not return a video track.');
      return;
    }

    streamRef.current = stream;
    videoTrackRef.current = videoTrack;
    setVideoTrackEnabled(videoTrack.enabled);
    const controller = new PhoneCameraController({
      pairGen: redeemed.pairGen,
      track: videoTrack as unknown as CameraTrackLike,
    });
    controllerRef.current = controller;
    setSettings(controller.getSettingsSnapshot());
    watchCamera(videoTrack);
    setStage('active');

    // Attach local viewfinder preview (muted, video-only).
    requestAnimationFrame(() => {
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    });

    const client = new SignalingClient({
      roomCode: redeemed.roomCode,
      sessionToken: '', // Companion uses single-use pairing ticket; fresh QR required if revoked.
      callbacks: {
        onPolicy: setPolicy,
        onConnectionStateChange: (state) => {
          if (state !== 'disconnected' || clientRef.current !== client) return;
          // The room ends a pairing whose phone drops off, so the camera must not stay on.
          void teardownAll().then(() => {
            setLinkLost(true);
            setStage('revoked');
          });
        },
        onAuthenticated: () => {
          const pc = new CompanionPeerConnection({
            side: 'companion',
            remotePeerId: redeemed.ownerPeerId,
            callbacks: {
              onSignalOffer: (to, sdp) => client.sendOffer(to, sdp),
              onSignalAnswer: (to, sdp) => client.sendAnswer(to, sdp),
              onSignalIce: (to, candidate) => client.sendIce(to, candidate),
              onTurnRequest: (to, reason) => client.sendTurnRequest(to, reason),
              onRelayNotice: setRelayNotice,
              onStateChange: handleLinkState,
              onDiagnostics: setDiagnostics,
              onSample: (sample) => setRoute(sample.route),
              onTransferChannel: (channel) => {
                transferSessionRef.current?.destroy();
                const syncTransferOpen = () => setTransferReady(channel.readyState === 'open');
                transferSessionRef.current = new PageTransferSession({
                  channel,
                  onPageReceived: (page) => {
                    if (!page.pageId.startsWith('sketch_')) {
                      return;
                    }
                    const copy = new Uint8Array(page.bytes.byteLength);
                    copy.set(page.bytes);
                    const blob = new Blob([copy.buffer], { type: page.mimeType });
                    const url = URL.createObjectURL(blob);
                    const prevUrl = sketchUrlsRef.current.get(page.pageId);
                    if (prevUrl) {
                      URL.revokeObjectURL(prevUrl);
                    }
                    sketchUrlsRef.current.set(page.pageId, url);
                    const pendingMeta = pendingSketchMetaRef.current;
                    if (
                      pendingMeta &&
                      page.pageId === `sketch_${pendingMeta.pageId}_r${pendingMeta.pageRevision}`
                    ) {
                      setSketchPage({ meta: pendingMeta, objectUrl: url });
                    }
                  },
                });
                channel.addEventListener('open', syncTransferOpen);
                channel.addEventListener('close', syncTransferOpen);
                syncTransferOpen();
              },
              onControlChannel: (channel) => {
                controlChannelRef.current = channel;
                const sendCapabilities = () => {
                  if (channel.readyState === 'open' && controllerRef.current) {
                    channel.send(JSON.stringify(controllerRef.current.getCapabilitiesMessage()));
                  }
                };
                channel.addEventListener('open', sendCapabilities);
                channel.addEventListener('message', (event) => {
                  if (typeof event.data !== 'string' || !controllerRef.current) {
                    return;
                  }
                  if (event.data === 'preview-pressure') {
                    pcRef.current?.reportPreviewPressure();
                    return;
                  }
                  // Handle Phase 4B ink sync from owner laptop.
                  const sketchMsg = parseCompanionSketchMessage(event.data);
                  if (sketchMsg && sketchMsg.type === 'companion-ink-sync') {
                    if (sketchMsg.pairGen !== redeemed.pairGen) {
                      return;
                    }
                    pendingSketchMetaRef.current = sketchMsg.page;
                    setSketchStrokes(sketchMsg.strokes);
                    setSketchInkLocked(Boolean(sketchMsg.inkLocked));
                    const key = `sketch_${sketchMsg.page.pageId}_r${sketchMsg.page.pageRevision}`;
                    const cachedUrl = sketchUrlsRef.current.get(key);
                    if (cachedUrl) {
                      setSketchPage({ meta: sketchMsg.page, objectUrl: cachedUrl });
                    }
                    return;
                  }

                  void controllerRef.current.handleCommand(event.data).then(async (result) => {
                    if (result.action === 'setLiveDesk') {
                      pcRef.current?.setLiveDesk(Boolean(result.settings.live));
                    }
                    // Phase 4B hardware safety: suspend video forwarding BEFORE showing Sketch Pad.
                    if (result.action === 'setMode' && result.status === 'applied') {
                      if (result.settings.mode === 'sketch') {
                        pcRef.current?.setLiveDesk(false);
                        await pcRef.current?.suspendVideoForwarding();
                        if (videoRef.current) {
                          videoRef.current.srcObject = null;
                        }
                        setVideoTrackEnabled(Boolean(videoTrackRef.current?.enabled));
                        setMode('sketch');
                      } else {
                        const track = videoTrackRef.current;
                        if (track) await pcRef.current?.resumeVideoForwarding(track);
                        setVideoTrackEnabled(Boolean(track?.enabled));
                        setMode('camera');
                        requestAnimationFrame(() => {
                          if (videoRef.current && streamRef.current) {
                            videoRef.current.srcObject = streamRef.current;
                          }
                        });
                      }
                    }

                    setSettings(result.settings);
                    setLastCommandSummary(
                      `${result.action}: ${result.status}${result.reason ? ` (${result.reason})` : ''}`
                    );
                    if (channel.readyState === 'open') {
                      channel.send(JSON.stringify(result));
                    }

                    // Phase 3C: execute real phone-side capture ladder and send private draft to owner.
                    if (
                      result.action === 'shutter' &&
                      result.status === 'applied' &&
                      !controllerRef.current?.isRevoked() &&
                      !controllerRef.current?.isPaused() &&
                      videoTrackRef.current
                    ) {
                      try {
                        setDraftStatus('Capturing full-resolution still…');
                        const captured = await captureStillFromCamera({
                          track: videoTrackRef.current as unknown as CameraTrackLike,
                          videoElement: videoRef.current,
                        });
                        const sanitized = await sanitizeAndNormalizeImage(
                          captured.bytes,
                          captured.mimeType
                        );
                        await sendPrivateDraftToOwner({
                          bytes: sanitized.bytes,
                          mimeType: sanitized.mimeType,
                          pageId: `shutter_${result.reqId}`,
                          label: `capture (${captured.method})`,
                        });
                      } catch (capErr) {
                        setDraftStatus(
                          capErr instanceof Error ? capErr.message : 'Camera capture failed.'
                        );
                      }
                    }
                  });
                });
                sendCapabilities();
              },
            },
          });
          pc.attachLocalVideoTrack(videoTrack, stream);
          pcRef.current = pc;
          setDiagnostics(pc.getDiagnostics());
          client.sendCompanionReady(redeemed.pairGen);
        },
        onPresence: () => undefined,
        onWakeAck: () => undefined,
        onSignal: (signalMsg) => {
          if (!pcRef.current || signalMsg.from !== redeemed.ownerPeerId) {
            return;
          }
          if (signalMsg.type === 'offer') {
            void pcRef.current.handleRemoteOffer(signalMsg.sdp);
          } else if (signalMsg.type === 'ice') {
            void pcRef.current.handleRemoteIce(signalMsg.candidate);
          }
        },
        onTurn: (turnMsg) => {
          if (turnMsg.targetPeerId !== redeemed.ownerPeerId) return;
          if (turnMsg.type === 'turn-credentials') {
            pcRef.current?.applyTurnCredentials(turnMsg);
          } else {
            pcRef.current?.denyTurn(turnMsg.message);
          }
        },
        onCompanionRevoked: () => {
          void teardownAll().then(() => {
            setStage('revoked');
          });
        },
        onError: (_code, message) => {
          setErrorMessage(message);
        },
      },
    });

    clientRef.current = client;
    client.connect(redeemed.wsTicket);
  }, [handleLinkState, redeemed, sendPrivateDraftToOwner, teardownAll, watchCamera]);

  const handleGalleryImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])].slice(0, MAX_DECK_PAGES);
    event.target.value = '';
    setErrorMessage(null);
    try {
      for (const [index, file] of files.entries()) {
        setDraftStatus('Validating & stripping metadata…');
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const sanitized = await sanitizeAndNormalizeImage(rawBytes, file.type);
        await sendPrivateDraftToOwner({
          bytes: sanitized.bytes,
          mimeType: sanitized.mimeType,
          pageId: `import_${Date.now()}_${index}`,
          label: file.name || 'imported-photo',
        });
      }
    } catch (err) {
      setDraftStatus(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not import that image file.'
      );
    }
  };

  const handleTogglePause = useCallback(async () => {
    if (!controllerRef.current) {
      return;
    }
    const controller = controllerRef.current;
    setErrorMessage(null);
    setPauseReason(null);
    if (paused && videoTrackRef.current?.readyState === 'ended') {
      try {
        const stream = await openRearCamera();
        const track = stream.getVideoTracks()[0]!;
        if (controllerRef.current !== controller || controller.isRevoked()) {
          track.stop();
          return;
        }
        streamRef.current = stream;
        videoTrackRef.current = track;
        watchCamera(track);
        controller.replaceTrack(track as unknown as CameraTrackLike);
        if (controller.getMode() === 'camera') {
          await pcRef.current?.resumeVideoForwarding(track);
          if (videoRef.current) videoRef.current.srcObject = stream;
        }
      } catch (err) {
        setErrorMessage(cameraErrorText(err));
        return;
      }
    }
    publishState(await controller.setPaused(!paused));
  }, [paused, publishState, watchCamera]);

  const handleRevoke = useCallback(async () => {
    if (redeemed) {
      clientRef.current?.sendCompanionRevoke(redeemed.pairGen);
    }
    await teardownAll();
    setStage('revoked');
  }, [redeemed, teardownAll]);

  const handleExitSketchMode = useCallback(async () => {
    if (!controllerRef.current) {
      return;
    }
    const stateMsg = await controllerRef.current.setMode('camera');
    if (videoTrackRef.current) {
      await pcRef.current?.resumeVideoForwarding(videoTrackRef.current);
      setVideoTrackEnabled(videoTrackRef.current.enabled);
    }
    setMode('camera');
    setSettings(stateMsg.settings);
    requestAnimationFrame(() => {
      if (videoRef.current && streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
      }
    });
    if (controlChannelRef.current?.readyState === 'open') {
      controlChannelRef.current.send(JSON.stringify(stateMsg));
    }
  }, []);

  const handleSketchCommitStroke = useCallback(
    (stroke: InkStroke) => {
      const channel = controlChannelRef.current;
      if (!redeemed || !sketchPage || !channel || channel.readyState !== 'open') {
        return;
      }
      const ownerStroke: InkStroke = {
        ...stroke,
        authorPeerId: redeemed.ownerPeerId,
      };
      setSketchStrokes((prev) => [...prev, ownerStroke]);
      channel.send(
        JSON.stringify({
          v: INK_PROTOCOL_VERSION,
          type: 'companion-stroke-commit',
          pairGen: redeemed.pairGen,
          roomEpoch: sketchPage.meta.roomEpoch,
          pageId: sketchPage.meta.pageId,
          pageRevision: sketchPage.meta.pageRevision,
          stroke: ownerStroke,
        })
      );
    },
    [redeemed, sketchPage]
  );

  const handleSketchUndo = useCallback(
    (strokeId?: string) => {
      const channel = controlChannelRef.current;
      if (!redeemed || !sketchPage || !channel || channel.readyState !== 'open') {
        return;
      }
      const targetId =
        strokeId ??
        [...sketchStrokes].reverse().find((s) => s.authorPeerId === redeemed.ownerPeerId)?.strokeId;
      if (!targetId) {
        return;
      }
      setSketchStrokes((prev) => prev.filter((s) => s.strokeId !== targetId));
      channel.send(
        JSON.stringify({
          v: INK_PROTOCOL_VERSION,
          type: 'companion-stroke-undo',
          pairGen: redeemed.pairGen,
          roomEpoch: sketchPage.meta.roomEpoch,
          pageId: sketchPage.meta.pageId,
          pageRevision: sketchPage.meta.pageRevision,
          strokeId: targetId,
        })
      );
    },
    [redeemed, sketchPage, sketchStrokes]
  );

  const handleSketchPointerMove = useCallback(
    (x: number, y: number) => {
      const channel = controlChannelRef.current;
      if (!redeemed || !sketchPage || !channel || channel.readyState !== 'open') {
        return;
      }
      channel.send(
        JSON.stringify({
          v: INK_PROTOCOL_VERSION,
          type: 'companion-pointer',
          pairGen: redeemed.pairGen,
          roomEpoch: sketchPage.meta.roomEpoch,
          pageId: sketchPage.meta.pageId,
          pageRevision: sketchPage.meta.pageRevision,
          x,
          y,
          color: '#dc2626',
        })
      );
    },
    [redeemed, sketchPage]
  );

  if (stage === 'redeeming') {
    return (
      <section className="card" data-testid="companion-redeeming">
        <p className="eyebrow">Phone camera pairing</p>
        <h1 className="hero-title">Verifying pairing link…</h1>
        <p className="lead-text">Checking your single-use pairing code with the study room.</p>
      </section>
    );
  }

  if (stage === 'invalid' || stage === 'error') {
    return (
      <section className="card" data-testid="companion-error-view">
        <p className="eyebrow">Phone camera pairing</p>
        <h1 className="hero-title">Pairing code unavailable</h1>
        <p className="lead-text" role="alert" data-testid="companion-error-message">
          {errorMessage ?? 'This pairing link is invalid or expired.'}
        </p>
        <button type="button" className="btn btn-primary" onClick={onExit}>
          Return to start screen
        </button>
      </section>
    );
  }

  if (stage === 'revoked') {
    return (
      <section className="card" data-testid="companion-revoked-view">
        <p className="eyebrow">Phone camera unpaired</p>
        <h1 className="hero-title">Camera stopped &amp; unpaired</h1>
        {linkLost && (
          <p className="feedback" role="status" data-testid="companion-link-lost">
            This phone lost its connection to the room, for example when it changed networks.
          </p>
        )}
        <p className="lead-text">
          All video tracks have been stopped, torch forced off, pending drafts aborted, and this
          pairing generation is permanently revoked. Scan a new QR code from your laptop to pair
          again.
        </p>
        <button type="button" className="btn btn-primary" onClick={onExit}>
          Done
        </button>
      </section>
    );
  }

  if (stage === 'consent' && redeemed) {
    return (
      <section className="card" data-testid="companion-consent-view">
        <p className="eyebrow">Private camera accessory · Room {redeemed.roomCode}</p>
        <h1 className="hero-title" data-testid="companion-consent-heading">
          Allow {redeemed.ownerNickname} to control this camera?
        </h1>
        <p className="lead-text">
          This phone pairs privately with <strong>{redeemed.ownerNickname}</strong>&apos;s laptop
          only. Video only — no microphone or speaker audio will be used, and classmates cannot see
          this preview.
        </p>

        {errorMessage && (
          <div className="feedback feedback-error" role="alert" data-testid="companion-camera-error">
            {errorMessage}
          </div>
        )}

        <div className="action-stack">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              void handleApproveAndStartCamera();
            }}
            data-testid="companion-approve-button"
          >
            Allow camera &amp; pair
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onExit}
            data-testid="companion-decline-button"
          >
            Decline
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="card"
      data-testid="companion-active-view"
      data-companion-mode={mode}
      data-video-track-enabled={String(videoTrackEnabled)}
      data-torch-on={String(Boolean(settings.torch))}
    >
      <div className="room-header">
        <div>
          <p className="eyebrow">
            Paired • StudyLounge · Room{' '}
            {redeemed?.roomCode}
          </p>
          <h1 className="hero-title">
            {settings.live ? 'Classmates can see this' : `Private to ${redeemed?.ownerNickname}`}
          </h1>
        </div>
        <span
          className={`badge ${
            paused
              ? 'badge-warning'
              : mode === 'sketch'
                ? 'badge-primary'
                : rtcState === 'connected'
                  ? 'badge-success'
                  : 'badge-neutral'
          }`}
          data-testid="companion-status-badge"
        >
          {paused ? 'Paused' : mode === 'sketch' ? 'Sketch Pad' : 'Camera'}
        </span>
        <CompanionLinkBadge state={rtcState} />
      </div>
      <RouteBadge route={rtcState === 'connected' ? route : undefined} />
      <p className="muted-text">Relay policy {policy === 'auto' ? 'Auto' : 'Direct only'}</p>
      <CompanionLinkDetails
        state={rtcState}
        diagnostics={diagnostics}
        route={route}
        relayNotice={relayNotice}
        retry={() => {
          pcRef.current?.retryDirect();
          if (!redeemed || !clientRef.current?.sendCompanionReady(redeemed.pairGen)) {
            setErrorMessage('Signaling closed. Unpair and scan a fresh QR code.');
          }
        }}
      />

      <div className="segments phone-modes">
        <button aria-pressed={mode === 'camera'} onClick={() => {if (mode === 'sketch') void handleExitSketchMode();}}>Camera</button>
            <button aria-pressed={mode === 'sketch'} disabled={paused || settings.live || mode === 'sketch'} onClick={async () => {
              const controller = controllerRef.current;
              if (!controller) return;
              const state = await controller.setMode('sketch');
              await pcRef.current?.suspendVideoForwarding();
              publishState(state);
              setMode('sketch');
            }}>Sketch Pad</button>
      </div>
      {mode === 'sketch' ? (
        <>
          <div className="sketch-mode-banner" data-testid="companion-sketch-badge">
            Sketch Pad — shared ink live with room (camera paused)
          </div>
          {rtcState !== 'connected' && (
            <p className="feedback" role="status" data-testid="companion-sketch-reconnecting">
              Reconnecting. Drawing is paused so nothing is lost.
            </p>
          )}

          {sketchPage && redeemed ? (
            <StudyCanvas
              page={sketchPage.meta}
              imageUrl={sketchPage.objectUrl}
              strokes={sketchStrokes}
              remotePointers={[]}
              authorPeerId={redeemed.ownerPeerId}
              mode="sketch-pad"
              inkLocked={sketchInkLocked || rtcState !== 'connected'}
              onCommitStroke={handleSketchCommitStroke}
              onUndo={handleSketchUndo}
              onPointerMove={handleSketchPointerMove}
              onPointerClear={() => undefined}
            />
          ) : (
            <p className="panel-note" data-testid="companion-sketch-loading">
              Loading the approved study page from your laptop…
            </p>
          )}

          <div className="action-row" style={{ marginTop: '0.85rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                void handleExitSketchMode();
              }}
              data-testid="companion-exit-sketch-button"
            >
              Back to Camera
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void handleRevoke();
              }}
              data-testid="companion-revoke-button"
            >
              Unpair / Revoke
            </button>
          </div>
        </>
      ) : (
        <>
          {settings.live && (
            <div className="live-banner" role="status" data-testid="companion-live-indicator">
              <p>
                <span className="badge badge-live">LIVE DESK</span> {LIVE_DESK_NOTE}
              </p>
              <button
                type="button"
                className="btn btn-primary btn-compact"
                onClick={() => void stopLive()}
                data-testid="companion-stop-live-button"
              >
                Stop live desk
              </button>
            </div>
          )}
          {paused && pauseReason && (
            <p className="feedback" role="status" data-testid="companion-pause-reason">
              {pauseReason}
            </p>
          )}
          <p className="panel-note">
            Video only (no mic/speaker). Captured photos and imports go privately to your laptop
            first.{' '}
            {settings.live
              ? 'Classmates see this live picture, but no photo until you approve it.'
              : 'Classmates see nothing until you approve.'}
          </p>

          <div className={capturing ? 'viewfinder-box blink' : 'viewfinder-box'}>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`viewfinder-video ${paused ? 'viewfinder-paused' : ''}`}
              style={{ filter: boost ? "grayscale(1) contrast(1.5)" : undefined, transform: `rotate(${settings.rotation}deg)` }}
              data-testid="companion-local-video"
            />
          </div>

          <div className="phone-tools">

            {['Torch','Zoom'].map(label => <button key={label} disabled={paused} onClick={async () => {
              const controller = controllerRef.current;
              if (!controller) return;
              const result = await controller.handleCommand(JSON.stringify({v:1,type:'command',pairGen:redeemed?.pairGen,
                reqId:'local_'+Date.now(), ...(label === 'Torch' ? {action:'setTorch',enabled:!settings.torch} :
                  {action:'setZoom',value:(settings.zoom ?? 1) > 1 ? 1 : 2})}));
              if (result.status !== 'applied') setDraftStatus(label + ' is unavailable on this camera.');
              publishState(controller.getStateMessage());
            }}>{label}{label === 'Zoom' ? ' '+(settings.zoom ?? 1)+'×' : settings.torch ? ' on' : ''}</button>)}
            <button aria-pressed={boost} onClick={() => setBoost(v => !v)}>Ink Boost {boost ? 'on' : 'off'}</button>
          </div>
          <div className="phone-tools">
            <span key={batch.length} className="batch-count">{batch.length} pages</span>
            <button className="shutter" aria-label="Capture page" disabled={paused || capturing || batch.length >= 5}
              onClick={async () => {
                const track = videoTrackRef.current;
                if (!videoRef.current || !track) return;
                setCapturing(true);
                try {
                  const still = await captureStillFromCamera({track:track as unknown as CameraTrackLike,videoElement:videoRef.current});
                  const page = await renderApprovedDerivative(still.bytes,still.mimeType,{crop:FULL_CROP,inkBoost:boost});
                  if (track === videoTrackRef.current) setBatch(prev => [...prev, page]);
                } catch { setDraftStatus('Could not capture page. Try again.'); }
                finally { setCapturing(false); }
              }}/>
            <button disabled={!batch.length || capturing || !transferReady} onClick={async () => {
              setCapturing(true);
              try {
                for (const page of batch) {
                  if (!await sendPrivateDraftToOwner({...page,pageId:'shutter_'+Date.now(),label:'phone capture'})) break;
                  setBatch(prev => prev.slice(1));
                }
              } catch { setDraftStatus('Transfer interrupted. Retry remaining pages.'); }
              finally { setCapturing(false); }
            }} data-testid="companion-send-batch-button">Send to owner ({batch.length})</button>
            {batch.length > 0 && <button disabled={capturing} onClick={() => setBatch(prev => prev.slice(0,-1))}>Undo last</button>}
          </div>
          {lastCommandSummary && (
            <p className="muted-text" data-testid="companion-last-command">
              Last command: {lastCommandSummary}
            </p>
          )}

          {draftStatus && (
            <p
              className="feedback feedback-success"
              role="status"
              data-testid="companion-draft-status"
            >
              {draftStatus}
            </p>
          )}

          {errorMessage && (
            <div className="feedback feedback-error" role="alert">
              {errorMessage}
            </div>
          )}

          <input
            ref={importInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="sr-only"
            onChange={(e) => {
              void handleGalleryImport(e);
            }}
            data-testid="companion-import-input"
          />

          <div className="action-row" style={{ marginTop: '0.85rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!transferReady || rtcState !== 'connected'}
              onClick={() => importInputRef.current?.click()}
              data-testid="companion-import-button"
            >
              Import gallery / screenshot
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                void handleTogglePause();
              }}
              data-testid="companion-pause-button"
            >
              {paused ? 'Resume camera' : 'Pause camera'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void handleRevoke();
              }}
              data-testid="companion-revoke-button"
            >
              Unpair / Revoke
            </button>
          </div>
        </>
      )}
    </section>
  );
}
