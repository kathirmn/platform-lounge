import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { clampZoom, createZoomCoalescer } from '@platform-lounge/camera';
import {
  INK_PROTOCOL_VERSION,
  parseCompanionSketchMessage,
  type CompanionPointerMessage,
  type CompanionStrokeCommitMessage,
  type CompanionStrokeUndoMessage,
  type InkStroke,
} from '@platform-lounge/ink';
import {
  PROTOCOL_VERSION,
  createPairingUrl,
  parseCompanionControlMessage,
  type CameraCapabilities,
  type CameraRotationDegrees,
  type CameraSettingsSnapshot,
  type CompanionCommandResultMessage,
  type CompanionMode,
} from '@platform-lounge/protocol';
import { CompanionLinkBadge, CompanionLinkDetails } from '../companion/CompanionLinkStatus';
import { RouteBadge } from './RouteBadge';
import type { Route, CompanionDiagnostics, RelayNotice, PeerConnectionState } from '@platform-lounge/rtc';
import { PageTransferSession } from '@platform-lounge/transfer';
import { copyTextWithFallback } from '../lib/clipboard';
import { ApiError, requestCompanionPair } from '../signaling/client';
import type { PrivateDraftInput } from './PrivateDraftReview';
import type { ActiveSharedPageView } from './useStudyRoomRtc';

export interface ActiveCompanionHandle {
  readonly companionPeerId: string;
  readonly pairGen: number;
  readonly route: Route;
  readonly relayNotice: RelayNotice | null;
  readonly diagnostics: CompanionDiagnostics;
  readonly retry: () => void;
  readonly rtcState: PeerConnectionState;
  readonly remoteStream: MediaStream | null;
  readonly controlChannel: RTCDataChannel | null;
  readonly transferChannel: RTCDataChannel | null;
}

interface OwnerCompanionPanelProps {
  readonly roomCode: string;
  readonly sessionToken: string;
  readonly activeCompanion: ActiveCompanionHandle | null;
  readonly activeSharedPage: ActiveSharedPageView | null;
  readonly inkStrokes: readonly InkStroke[];
  readonly inkLocked: boolean;
  readonly onRevokeCompanion: (pairGen: number) => void;
  readonly onDraftReceived: (draft: PrivateDraftInput) => void;
  readonly onRelayCompanionStroke: (
    msg: CompanionStrokeCommitMessage,
    expectedPairGen: number
  ) => boolean;
  readonly onRelayCompanionUndo: (
    msg: CompanionStrokeUndoMessage,
    expectedPairGen: number
  ) => boolean;
  readonly onRelayCompanionPointer: (
    msg: CompanionPointerMessage,
    expectedPairGen: number
  ) => boolean;
}

function makeReqId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `req_${hex}`;
}

export function OwnerCompanionPanel({
  roomCode,
  sessionToken,
  activeCompanion,
  activeSharedPage,
  inkStrokes,
  inkLocked,
  onRevokeCompanion,
  onDraftReceived,
  onRelayCompanionStroke,
  onRelayCompanionUndo,
  onRelayCompanionPointer,
}: OwnerCompanionPanelProps) {
  const [pairingUrl, setPairingUrl] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [pairError, setPairError] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [copiedPair, setCopiedPair] = useState(false);

  const [capabilities, setCapabilities] = useState<CameraCapabilities | null>(null);
  const [settings, setSettings] = useState<CameraSettingsSnapshot>({
    rotation: 0,
    paused: false,
    mode: 'camera',
  });
  const [channelOpen, setChannelOpen] = useState(false);
  const [lastResult, setLastResult] = useState<CompanionCommandResultMessage | null>(null);

  const [playBlocked, setPlayBlocked] = useState(false);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const transferSessionRef = useRef<PageTransferSession | null>(null);
  const lastSyncedSketchKeyRef = useRef<string | null>(null);
  const onDraftReceivedRef = useRef(onDraftReceived);
  onDraftReceivedRef.current = onDraftReceived;
  const onRelayStrokeRef = useRef(onRelayCompanionStroke);
  onRelayStrokeRef.current = onRelayCompanionStroke;
  const onRelayUndoRef = useRef(onRelayCompanionUndo);
  onRelayUndoRef.current = onRelayCompanionUndo;
  const onRelayPointerRef = useRef(onRelayCompanionPointer);
  onRelayPointerRef.current = onRelayCompanionPointer;

  // Countdown timer for 5-minute QR expiry.
  useEffect(() => {
    if (!expiresAt || activeCompanion) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0) {
        setPairingUrl(null);
        setQrSvg(null);
        setExpiresAt(null);
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt, activeCompanion]);

  // Clear QR modal once companion pairs.
  useEffect(() => {
    if (activeCompanion) {
      setPairingUrl(null);
      setQrSvg(null);
      setExpiresAt(null);
      setPairError(null);
    } else {
      setCapabilities(null);
      setSettings({ rotation: 0, paused: false, mode: 'camera' });
      setChannelOpen(false);
      setLastResult(null);
      lastSyncedSketchKeyRef.current = null;
    }
  }, [activeCompanion]);

  const playPreview = useCallback((el: HTMLVideoElement) => {
    void el.play().catch((error: DOMException) => {
      if (el === previewVideoRef.current && error.name !== 'AbortError') setPlayBlocked(true);
    });
  }, []);

  const showPreview = settings.mode !== 'sketch' && activeCompanion?.rtcState === 'connected';

  // Bind remote video stream to private preview element (muted, video-only).
  useEffect(() => {
    const el = previewVideoRef.current;
    if (!el) {
      return;
    }
    el.srcObject = activeCompanion?.remoteStream ?? null;
    if (el.srcObject) playPreview(el);
    return () => {
      el.srcObject = null;
    };
  }, [activeCompanion?.remoteStream, showPreview, playPreview]);

  // Listen to companion-transfer DataChannel for incoming private drafts (phone -> owner only)
  // and reuse it to send approved pages to the phone for Sketch Pad mode.
  useEffect(() => {
    const transferChannel = activeCompanion?.transferChannel;
    if (!transferChannel) {
      transferSessionRef.current = null;
      return;
    }
    const session = new PageTransferSession({
      channel: transferChannel,
      onPageReceived: (page) => {
        const isImport = page.pageId.startsWith('import_');
        onDraftReceivedRef.current({
          draftId: page.transferId,
          source: isImport ? 'companion-import' : 'companion-shutter',
          label: isImport ? 'phone-import.jpg' : 'phone-capture.jpg',
          bytes: page.bytes,
          mimeType: page.mimeType,
        });
      },
    });
    transferSessionRef.current = session;
    return () => {
      session.destroy();
      if (transferSessionRef.current === session) {
        transferSessionRef.current = null;
      }
    };
  }, [activeCompanion?.transferChannel]);

  // Listen to companion-control DataChannel messages (camera results + Phase 4B sketch relay).
  useEffect(() => {
    const channel = activeCompanion?.controlChannel;
    if (!channel) {
      setChannelOpen(false);
      return;
    }

    const syncOpen = () => setChannelOpen(channel.readyState === 'open');
    const onMessage = (event: MessageEvent<unknown>) => {
      if (typeof event.data !== 'string') {
        return;
      }
      // First check Phase 4B companion sketch relay messages.
      const sketchMsg = parseCompanionSketchMessage(event.data);
      if (sketchMsg) {
        if (sketchMsg.type === 'companion-stroke-commit') {
          onRelayStrokeRef.current(sketchMsg, activeCompanion.pairGen);
        } else if (sketchMsg.type === 'companion-stroke-undo') {
          onRelayUndoRef.current(sketchMsg, activeCompanion.pairGen);
        } else if (sketchMsg.type === 'companion-pointer') {
          onRelayPointerRef.current(sketchMsg, activeCompanion.pairGen);
        }
        return;
      }

      const msg = parseCompanionControlMessage(event.data);
      if (!msg || msg.pairGen !== activeCompanion.pairGen) {
        return;
      }
      if (msg.type === 'capabilities') {
        setCapabilities(msg.capabilities);
        setSettings(msg.settings);
      } else if (msg.type === 'companion-state') {
        setSettings(msg.settings);
      } else if (msg.type === 'command-result') {
        setSettings(msg.settings);
        setLastResult(msg);
      }
    };

    channel.addEventListener('open', syncOpen);
    channel.addEventListener('close', syncOpen);
    channel.addEventListener('message', onMessage);
    syncOpen();

    return () => {
      channel.removeEventListener('open', syncOpen);
      channel.removeEventListener('close', syncOpen);
      channel.removeEventListener('message', onMessage);
    };
  }, [activeCompanion]);

  const sendCommand = useCallback(
    (payload: Record<string, unknown>, customReqId?: string) => {
      const channel = activeCompanion?.controlChannel;
      if (!activeCompanion || !channel || channel.readyState !== 'open') {
        return null;
      }
      const reqId = customReqId ?? makeReqId();
      channel.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'command',
          reqId,
          pairGen: activeCompanion.pairGen,
          ...payload,
        })
      );
      return reqId;
    },
    [activeCompanion]
  );

  // Keep paired phone synced with the active page & committed strokes while in Sketch Mode.
  useEffect(() => {
    if (
      !activeCompanion ||
      !channelOpen ||
      settings.mode !== 'sketch' ||
      !activeSharedPage
    ) {
      return;
    }
    const controlChannel = activeCompanion.controlChannel;
    if (!controlChannel || controlChannel.readyState !== 'open') {
      return;
    }

    const sketchPageKey = `sketch_${activeSharedPage.meta.pageId}_r${activeSharedPage.meta.pageRevision}`;
    if (lastSyncedSketchKeyRef.current !== sketchPageKey && transferSessionRef.current) {
      lastSyncedSketchKeyRef.current = sketchPageKey;
      void transferSessionRef.current.sendPage({
        transferId: `sktx_${Date.now()}`,
        pageId: sketchPageKey,
        mimeType: activeSharedPage.mimeType,
        bytes: activeSharedPage.bytes,
      });
    }

    controlChannel.send(
      JSON.stringify({
        v: INK_PROTOCOL_VERSION,
        type: 'companion-ink-sync',
        pairGen: activeCompanion.pairGen,
        page: activeSharedPage.meta,
        strokes: inkStrokes,
        inkLocked,
      })
    );
  }, [activeCompanion, activeSharedPage, channelOpen, inkLocked, inkStrokes, settings.mode]);

  const zoomCoalescer = useMemo(
    () =>
      createZoomCoalescer((value) => {
        sendCommand({ action: 'setZoom', value });
      }, 80),
    [sendCommand]
  );

  useEffect(() => {
    return () => zoomCoalescer.cancel();
  }, [zoomCoalescer]);

  const handleGenerateQr = useCallback(async () => {
    setPairBusy(true);
    setPairError(null);
    setCopiedPair(false);
    try {
      const issued = await requestCompanionPair(roomCode, sessionToken);
      const url = createPairingUrl(window.location.origin, issued.roomCode, issued.pairingSecret);
      // Pure client-side SVG QR encoding — zero external network requests.
      const svg = await QRCode.toString(url, {
        type: 'svg',
        margin: 2,
        width: 200,
        errorCorrectionLevel: 'M',
      });
      setPairingUrl(url);
      setQrSvg(svg);
      setExpiresAt(issued.expiresAt);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'companion_already_active') {
        setPairError('A companion phone is already active in this room (pilot cap: 1 per room).');
      } else {
        setPairError('Could not generate a pairing QR code right now.');
      }
    } finally {
      setPairBusy(false);
    }
  }, [roomCode, sessionToken]);

  const handleCopyPairUrl = useCallback(async () => {
    if (!pairingUrl) {
      return;
    }
    const ok = await copyTextWithFallback(pairingUrl);
    setCopiedPair(ok);
  }, [pairingUrl]);

  const isSketchMode = settings.mode === 'sketch';
  const controlsDisabled =
    !activeCompanion ||
    !channelOpen ||
    settings.paused ||
    isSketchMode ||
    activeCompanion.rtcState !== 'connected';

  const handleToggleMode = () => {
    const nextMode: CompanionMode = isSketchMode ? 'camera' : 'sketch';
    sendCommand({ action: 'setMode', mode: nextMode });
  };

  const handleRotate = () => {
    const next = (((settings.rotation + 90) % 360) as CameraRotationDegrees);
    sendCommand({ action: 'setRotation', degrees: next });
  };

  const handleToggleTorch = () => {
    const nextEnabled = !settings.torch;
    sendCommand({ action: 'setTorch', enabled: nextEnabled });
  };

  const handleShutter = () => {
    sendCommand({ action: 'shutter' });
  };

  const formatCountdown = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}:${String(rem).padStart(2, '0')}`;
  };

  return (
    <section
      className="companion-panel"
      aria-labelledby="companion-heading"
      data-testid="owner-companion-panel"
    >
      <div className="panel-header">
        <h2 id="companion-heading" className="section-title">
          Phone camera accessory
        </h2>
        {activeCompanion ? (
          <span
            className={`badge ${
              settings.paused
                ? 'badge-warning'
                : isSketchMode
                  ? 'badge-primary'
                  : 'badge-neutral'
            }`}
            data-testid="owner-companion-badge"
          >
            {settings.paused
              ? 'Phone paused'
              : isSketchMode
                ? `Sketch Pad (gen ${activeCompanion.pairGen})`
                : `Paired (gen ${activeCompanion.pairGen})`}
          </span>
        ) : (
          <span className="badge badge-neutral">Not paired</span>
        )}
        {activeCompanion && <CompanionLinkBadge state={activeCompanion.rtcState} />}
      </div>

      {!activeCompanion ? (
        <>
          <p className="panel-note">
            Pair your own phone as a private video-only desk camera. Classmates never see your
            preview.
          </p>

          <div className="action-row">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={pairBusy}
              onClick={() => {
                void handleGenerateQr();
              }}
              data-testid="pair-phone-button"
            >
              {pairBusy ? 'Generating QR…' : pairingUrl ? 'Regenerate QR code' : 'Pair phone camera'}
            </button>
          </div>

          {pairError && (
            <div className="feedback feedback-error" role="alert" data-testid="pair-error">
              {pairError}
            </div>
          )}

          {pairingUrl && qrSvg && (
            <div className="qr-card" data-testid="companion-qr-card">
              <div
                className="qr-svg"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
                aria-label="Phone pairing QR code"
                data-testid="companion-qr-svg"
              />
              <div className="qr-meta">
                <p className="muted-text" data-testid="qr-expiry-countdown">
                  Single-use link expires in <strong>{formatCountdown(secondsLeft)}</strong>
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  onClick={() => {
                    void handleCopyPairUrl();
                  }}
                  data-testid="copy-pairing-link"
                >
                  {copiedPair ? 'Pairing link copied' : 'Copy pairing link'}
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div data-testid="owner-companion-preview">
          <RouteBadge route={activeCompanion.rtcState === 'connected' ? activeCompanion.route : undefined} />
          <CompanionLinkDetails
            state={activeCompanion.rtcState}
            diagnostics={activeCompanion.diagnostics}
            route={activeCompanion.route}
            relayNotice={activeCompanion.relayNotice}
            retry={activeCompanion.retry}
          />
          <div className="private-banner" data-testid="private-preview-badge">
            {isSketchMode
              ? 'Phone in Sketch Pad mode — camera & torch off; phone strokes relay under your name'
              : 'Private preview — classmates cannot see this yet'}
          </div>

          {showPreview && (
            <div className="viewfinder-box">
              <video
                ref={previewVideoRef}
                onLoadedMetadata={(event) => playPreview(event.currentTarget)}
                onPlaying={() => setPlayBlocked(false)}
                autoPlay
                playsInline
                muted
                className={`viewfinder-video ${settings.paused ? 'viewfinder-paused' : ''}`}
                style={{ transform: `rotate(${settings.rotation}deg)` }}
                data-testid="owner-preview-video"
              />
            </div>
          )}

          {showPreview && playBlocked && (
            <button type="button" className="btn btn-secondary"
              onClick={() => previewVideoRef.current && playPreview(previewVideoRef.current)}>
              Play preview
            </button>
          )}

          <div className="companion-controls">
            <div className="action-row">
              <button
                type="button"
                className={`btn btn-compact ${isSketchMode ? 'btn-primary' : 'btn-secondary'}`}
                disabled={
                  !channelOpen ||
                  activeCompanion.rtcState !== 'connected' ||
                  (!isSketchMode && !activeSharedPage)
                }
                onClick={handleToggleMode}
                data-testid="companion-mode-toggle"
              >
                {isSketchMode ? 'Back to Camera' : 'Switch to Sketch Pad'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-compact"
                disabled={controlsDisabled || !capabilities?.torch}
                onClick={handleToggleTorch}
                data-testid="remote-torch-toggle"
              >
                {capabilities?.torch
                  ? settings.torch
                    ? 'Torch: ON'
                    : 'Torch: OFF'
                  : 'Torch unsupported'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-compact"
                disabled={controlsDisabled}
                onClick={handleRotate}
                data-testid="remote-rotate-button"
              >
                Rotate ({settings.rotation}°)
              </button>

              <button
                type="button"
                className="btn btn-primary btn-compact"
                disabled={controlsDisabled}
                onClick={handleShutter}
                data-testid="remote-shutter-button"
              >
                Capture page
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={() => onRevokeCompanion(activeCompanion.pairGen)}
                data-testid="owner-unpair-button"
              >
                Unpair phone
              </button>
            </div>

            {capabilities?.zoom ? (
              <div className="zoom-row">
                <label htmlFor="remote-zoom-slider" className="field-label">
                  Zoom ({(settings.zoom ?? capabilities.zoom.min).toFixed(1)}×)
                </label>
                <input
                  id="remote-zoom-slider"
                  type="range"
                  min={capabilities.zoom.min}
                  max={capabilities.zoom.max}
                  step={capabilities.zoom.step}
                  value={clampZoom(settings.zoom ?? capabilities.zoom.min, capabilities.zoom)}
                  disabled={controlsDisabled}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value);
                    zoomCoalescer.schedule(nextVal);
                  }}
                  data-testid="remote-zoom-slider"
                />
              </div>
            ) : (
              <p className="muted-text" data-testid="zoom-unsupported-note">
                Hardware zoom: not advertised by this camera
              </p>
            )}

            {lastResult && (
              <p className="muted-text" data-testid="companion-command-status">
                Last command ({lastResult.action}): <strong>{lastResult.status}</strong>
                {lastResult.reason ? ` (${lastResult.reason})` : ''}
                {lastResult.frameStub
                  ? ` · ${lastResult.frameStub.width}×${lastResult.frameStub.height}`
                  : ''}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
