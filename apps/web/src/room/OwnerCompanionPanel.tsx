import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { clampZoom, createZoomCoalescer } from '@platform-lounge/camera';
import {
  PROTOCOL_VERSION,
  createPairingUrl,
  parseCompanionControlMessage,
  type CameraCapabilities,
  type CameraRotationDegrees,
  type CameraSettingsSnapshot,
  type CompanionCommandResultMessage,
} from '@platform-lounge/protocol';
import type { PeerConnectionState } from '@platform-lounge/rtc';
import { PageTransferSession } from '@platform-lounge/transfer';
import { copyTextWithFallback } from '../lib/clipboard';
import { ApiError, requestCompanionPair } from '../signaling/client';
import type { PrivateDraftInput } from './PrivateDraftReview';

export interface ActiveCompanionHandle {
  readonly companionPeerId: string;
  readonly pairGen: number;
  readonly rtcState: PeerConnectionState;
  readonly remoteStream: MediaStream | null;
  readonly controlChannel: RTCDataChannel | null;
  readonly transferChannel: RTCDataChannel | null;
}

interface OwnerCompanionPanelProps {
  readonly roomCode: string;
  readonly sessionToken: string;
  readonly activeCompanion: ActiveCompanionHandle | null;
  readonly onRevokeCompanion: (pairGen: number) => void;
  readonly onDraftReceived: (draft: PrivateDraftInput) => void;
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
  onRevokeCompanion,
  onDraftReceived,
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
  });
  const [channelOpen, setChannelOpen] = useState(false);
  const [lastResult, setLastResult] = useState<CompanionCommandResultMessage | null>(null);

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const onDraftReceivedRef = useRef(onDraftReceived);
  onDraftReceivedRef.current = onDraftReceived;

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
      setSettings({ rotation: 0, paused: false });
      setChannelOpen(false);
      setLastResult(null);
    }
  }, [activeCompanion]);

  // Bind remote video stream to private preview element (muted, video-only).
  useEffect(() => {
    const el = previewVideoRef.current;
    if (!el) {
      return;
    }
    el.srcObject = activeCompanion?.remoteStream ?? null;
  }, [activeCompanion?.remoteStream]);

  // Listen to companion-transfer DataChannel for incoming private drafts (phone -> owner only).
  useEffect(() => {
    const transferChannel = activeCompanion?.transferChannel;
    if (!transferChannel) {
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
    return () => {
      session.destroy();
    };
  }, [activeCompanion?.transferChannel]);

  // Listen to companion-control DataChannel messages.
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

  const controlsDisabled =
    !activeCompanion || !channelOpen || settings.paused || activeCompanion.rtcState !== 'connected';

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
            className={`badge ${settings.paused ? 'badge-warning' : 'badge-success'}`}
            data-testid="owner-companion-badge"
          >
            {settings.paused ? 'Phone paused' : `Paired (gen ${activeCompanion.pairGen})`}
          </span>
        ) : (
          <span className="badge badge-neutral">Not paired</span>
        )}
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
          <div className="private-banner" data-testid="private-preview-badge">
            Private preview — classmates cannot see this yet
          </div>

          <div className="viewfinder-box">
            <video
              ref={previewVideoRef}
              autoPlay
              playsInline
              muted
              className={`viewfinder-video ${settings.paused ? 'viewfinder-paused' : ''}`}
              style={{ transform: `rotate(${settings.rotation}deg)` }}
              data-testid="owner-preview-video"
            />
          </div>

          <div className="companion-controls">
            <div className="action-row">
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
                Shutter test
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
