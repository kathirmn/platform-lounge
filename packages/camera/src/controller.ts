import {
  BoundedReqIdSet,
  PROTOCOL_VERSION,
  parseCompanionCommand,
  type CameraCapabilities,
  type CameraRotationDegrees,
  type CameraSettingsSnapshot,
  type CompanionCapabilitiesMessage,
  type CompanionCommandResultMessage,
  type CompanionMode,
  type CompanionStateMessage,
} from '@platform-lounge/protocol';
import {
  clampZoom,
  readCameraCapabilities,
  type CameraTrackLike,
} from './capabilities.js';

export interface PhoneCameraControllerOptions {
  readonly pairGen: number;
  readonly track: CameraTrackLike;
  readonly onStateChange?: (stateMsg: CompanionStateMessage) => void;
}

/**
 * Phone-side camera controller for Phase 3B / 4B.
 *
 * Enforces:
 * - Strict pairGen matching and bounded seen-reqId deduplication (idempotent shutters)
 * - Honest applied / unsupported / unconfirmed / failed command results
 * - Torch forced OFF before pause, backgrounding (visibilitychange), sketch mode, or revocation
 * - Live desk ends on pause, backgrounding, sketch mode or revocation and never restarts itself
 * - Commands queued before an interruption are discarded, never replayed
 * - Video-only operation (never touches audio)
 */
export class PhoneCameraController {
  public readonly pairGen: number;
  public capabilities: CameraCapabilities;

  private track: CameraTrackLike;
  private readonly onStateChange?: (stateMsg: CompanionStateMessage) => void;
  private readonly seenReqIds = new BoundedReqIdSet();

  private rotation: CameraRotationDegrees = 0;
  private mode: CompanionMode = 'camera';
  private paused = false;
  private revoked = false;
  private torchOn = false;
  private live = false;
  private epoch = 1;

  constructor(options: PhoneCameraControllerOptions) {
    if (options.track.kind !== 'video') {
      throw new Error('PhoneCameraController only accepts video tracks.');
    }
    this.pairGen = options.pairGen;
    this.track = options.track;
    this.capabilities = readCameraCapabilities(options.track);
    this.onStateChange = options.onStateChange;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public isRevoked(): boolean {
    return this.revoked;
  }

  public getMode(): CompanionMode {
    return this.mode;
  }

  public getSettingsSnapshot(): CameraSettingsSnapshot {
    let raw: { torch?: boolean; zoom?: number } = {};
    try {
      raw = this.track.getSettings?.() ?? {};
    } catch {
      raw = {};
    }

    return {
      ...(this.capabilities.torch
        ? { torch: typeof raw.torch === 'boolean' ? raw.torch : this.torchOn }
        : {}),
      ...(this.capabilities.zoom && typeof raw.zoom === 'number' ? { zoom: raw.zoom } : {}),
      rotation: this.rotation,
      paused: this.paused,
      mode: this.mode,
      live: this.live,
      epoch: this.epoch,
    };
  }

  public isLive(): boolean {
    return this.live;
  }

  /** Call when the link drops or the page is hidden. Older queued commands then fail as stale. */
  public invalidateQueuedCommands(): void {
    this.epoch += 1;
  }

  /** Ending the live desk always turns the torch off. Starting it is refused unless ready. */
  public async setLive(live: boolean): Promise<boolean> {
    if (!live) {
      this.live = false;
      await this.forceTorchOff();
      return true;
    }
    if (this.revoked || this.paused || this.mode !== 'camera' || this.track.readyState !== 'live') {
      return false;
    }
    this.live = true;
    return true;
  }

  /** Browsers may end the camera while hidden. The student reopens it with an explicit tap. */
  public replaceTrack(track: CameraTrackLike): void {
    if (track.kind !== 'video') {
      throw new Error('PhoneCameraController only accepts video tracks.');
    }
    this.track = track;
    this.capabilities = readCameraCapabilities(track);
    this.torchOn = false;
    track.enabled = !this.revoked && !this.paused && this.mode === 'camera';
  }

  public getCapabilitiesMessage(): CompanionCapabilitiesMessage {
    return {
      v: PROTOCOL_VERSION,
      type: 'capabilities',
      pairGen: this.pairGen,
      capabilities: this.capabilities,
      settings: this.getSettingsSnapshot(),
    };
  }

  public getStateMessage(): CompanionStateMessage {
    return {
      v: PROTOCOL_VERSION,
      type: 'companion-state',
      pairGen: this.pairGen,
      paused: this.paused,
      settings: this.getSettingsSnapshot(),
    };
  }

  public async forceTorchOff(): Promise<void> {
    this.torchOn = false;
    if (!this.capabilities.torch || typeof this.track.applyConstraints !== 'function') {
      return;
    }
    try {
      await this.track.applyConstraints({ advanced: [{ torch: false }] });
    } catch {
      // Best-effort safety turn-off.
    }
  }

  public async setPaused(nextPaused: boolean): Promise<CompanionStateMessage> {
    if (this.revoked) {
      return this.getStateMessage();
    }
    if (nextPaused) {
      // Cut the picture first. Torch control can be slow on some phones.
      this.live = false;
      this.paused = true;
      this.track.enabled = false;
      await this.forceTorchOff();
    } else {
      this.paused = false;
      this.track.enabled = this.mode === 'camera';
    }
    const msg = this.getStateMessage();
    this.onStateChange?.(msg);
    return msg;
  }

  /**
   * Switches between live camera mode and Sketch Pad mode.
   * Hard Hardware Safety Rule: entering 'sketch' MUST force torch OFF and
   * suspend the camera track before Sketch Pad renders.
   */
  public async setMode(nextMode: CompanionMode): Promise<CompanionStateMessage> {
    if (this.revoked) {
      return this.getStateMessage();
    }
    if (nextMode === 'sketch') {
      this.live = false;
      this.mode = 'sketch';
      this.track.enabled = false;
      await this.forceTorchOff();
    } else {
      this.mode = 'camera';
      this.track.enabled = !this.paused;
    }
    const msg = this.getStateMessage();
    this.onStateChange?.(msg);
    return msg;
  }

  /**
   * Safety handler for `document.visibilityState === 'hidden'`:
   * forces torch OFF and pauses camera capture immediately.
   */
  public async handleVisibilityHidden(): Promise<CompanionStateMessage> {
    this.invalidateQueuedCommands();
    return this.setPaused(true);
  }

  public async revoke(): Promise<void> {
    if (this.revoked) {
      return;
    }
    this.revoked = true;
    this.live = false;
    this.paused = true;
    this.track.enabled = false;
    await this.forceTorchOff();
    try {
      this.track.stop();
    } catch {
      // Ignore stop errors.
    }
    this.seenReqIds.clear();
  }

  public async handleCommand(raw: unknown): Promise<CompanionCommandResultMessage> {
    const parsed = parseCompanionCommand(raw);
    if (!parsed.ok) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: parsed.reqId ?? 'invalid',
        pairGen: this.pairGen,
        action: 'unknown',
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: parsed.reason,
      };
    }

    const cmd = parsed.command;

    if (this.revoked) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: cmd.action,
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: 'companion_revoked',
      };
    }

    if (cmd.pairGen !== this.pairGen) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: cmd.action,
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: 'stale_pair_gen',
      };
    }

    if (this.seenReqIds.has(cmd.reqId)) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: cmd.action,
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: 'duplicate_req_id',
      };
    }
    this.seenReqIds.add(cmd.reqId);

    if (cmd.epoch !== undefined && cmd.epoch !== this.epoch) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: cmd.action,
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: 'stale_command',
      };
    }

    if (cmd.action === 'setLiveDesk') {
      const applied = await this.setLive(cmd.enabled);
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: 'setLiveDesk',
        status: applied ? 'applied' : 'failed',
        settings: this.getSettingsSnapshot(),
        ...(applied ? {} : { reason: this.paused ? 'camera_paused' : 'camera_not_live' }),
      };
    }

    if (cmd.action === 'setMode') {
      await this.setMode(cmd.mode);
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: 'setMode',
        status: 'applied',
        settings: this.getSettingsSnapshot(),
      };
    }

    if (this.paused) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: cmd.action,
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: 'camera_paused',
      };
    }

    if (
      this.mode === 'sketch' &&
      (cmd.action === 'shutter' ||
        cmd.action === 'setZoom' ||
        (cmd.action === 'setTorch' && cmd.enabled))
    ) {
      return {
        v: PROTOCOL_VERSION,
        type: 'command-result',
        reqId: cmd.reqId,
        pairGen: this.pairGen,
        action: cmd.action,
        status: 'failed',
        settings: this.getSettingsSnapshot(),
        reason: 'sketch_mode_active',
      };
    }

    switch (cmd.action) {
      case 'setTorch': {
        if (!this.capabilities.torch || typeof this.track.applyConstraints !== 'function') {
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'setTorch',
            status: 'unsupported',
            settings: this.getSettingsSnapshot(),
            reason: 'torch_not_supported',
          };
        }
        try {
          await this.track.applyConstraints({ advanced: [{ torch: cmd.enabled }] });
          const actual = this.track.getSettings?.().torch;
          if (actual === cmd.enabled) {
            this.torchOn = cmd.enabled;
            return {
              v: PROTOCOL_VERSION,
              type: 'command-result',
              reqId: cmd.reqId,
              pairGen: this.pairGen,
              action: 'setTorch',
              status: 'applied',
              settings: this.getSettingsSnapshot(),
            };
          }
          if (actual === undefined) {
            this.torchOn = cmd.enabled;
            return {
              v: PROTOCOL_VERSION,
              type: 'command-result',
              reqId: cmd.reqId,
              pairGen: this.pairGen,
              action: 'setTorch',
              status: 'unconfirmed',
              settings: this.getSettingsSnapshot(),
              reason: 'torch_setting_unreported',
            };
          }
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'setTorch',
            status: 'failed',
            settings: this.getSettingsSnapshot(),
            reason: 'torch_state_mismatch',
          };
        } catch {
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'setTorch',
            status: 'failed',
            settings: this.getSettingsSnapshot(),
            reason: 'apply_constraints_failed',
          };
        }
      }

      case 'setZoom': {
        if (!this.capabilities.zoom || typeof this.track.applyConstraints !== 'function') {
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'setZoom',
            status: 'unsupported',
            settings: this.getSettingsSnapshot(),
            reason: 'zoom_not_supported',
          };
        }
        const targetZoom = clampZoom(cmd.value, this.capabilities.zoom);
        try {
          await this.track.applyConstraints({ advanced: [{ zoom: targetZoom }] });
          const actual = this.track.getSettings?.().zoom;
          if (typeof actual === 'number') {
            const tolerance = Math.max(this.capabilities.zoom.step, 0.15);
            const matched = Math.abs(actual - targetZoom) <= tolerance;
            return {
              v: PROTOCOL_VERSION,
              type: 'command-result',
              reqId: cmd.reqId,
              pairGen: this.pairGen,
              action: 'setZoom',
              status: matched ? 'applied' : 'unconfirmed',
              settings: this.getSettingsSnapshot(),
              ...(matched ? {} : { reason: 'zoom_value_adjusted' }),
            };
          }
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'setZoom',
            status: 'unconfirmed',
            settings: this.getSettingsSnapshot(),
            reason: 'zoom_setting_unreported',
          };
        } catch {
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'setZoom',
            status: 'failed',
            settings: this.getSettingsSnapshot(),
            reason: 'apply_constraints_failed',
          };
        }
      }

      case 'setRotation': {
        this.rotation = cmd.degrees;
        return {
          v: PROTOCOL_VERSION,
          type: 'command-result',
          reqId: cmd.reqId,
          pairGen: this.pairGen,
          action: 'setRotation',
          status: 'applied',
          settings: this.getSettingsSnapshot(),
        };
      }

      case 'shutter': {
        if (this.track.readyState !== 'live' || !this.track.enabled) {
          return {
            v: PROTOCOL_VERSION,
            type: 'command-result',
            reqId: cmd.reqId,
            pairGen: this.pairGen,
            action: 'shutter',
            status: 'failed',
            settings: this.getSettingsSnapshot(),
            reason: 'camera_not_live',
          };
        }
        const settings = this.track.getSettings?.() ?? {};
        return {
          v: PROTOCOL_VERSION,
          type: 'command-result',
          reqId: cmd.reqId,
          pairGen: this.pairGen,
          action: 'shutter',
          status: 'applied',
          settings: this.getSettingsSnapshot(),
          frameStub: {
            width: typeof settings.width === 'number' ? settings.width : 0,
            height: typeof settings.height === 'number' ? settings.height : 0,
            timestamp: Date.now(),
          },
        };
      }
    }
  }
}
