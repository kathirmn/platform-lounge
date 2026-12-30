import { describe, expect, it, vi } from 'vitest';
import {
  PhoneCameraController,
  clampZoom,
  createZoomCoalescer,
  readCameraCapabilities,
  type CameraTrackLike,
  type ExtendedMediaTrackCapabilities,
  type ExtendedMediaTrackSettings,
} from './index.js';

function createMockCameraTrack(options?: {
  capabilities?: ExtendedMediaTrackCapabilities;
  initialSettings?: ExtendedMediaTrackSettings;
  failConstraints?: boolean;
  omitReportedSettings?: boolean;
}) {
  const settings: ExtendedMediaTrackSettings = {
    width: 1280,
    height: 720,
    ...(options?.initialSettings ?? {}),
  };

  const applyConstraints = vi.fn(
    async (constraints: MediaTrackConstraints & { advanced?: Array<Record<string, unknown>> }) => {
      if (options?.failConstraints) {
        throw new Error('Constraint failed');
      }
      const adv = constraints.advanced?.[0];
      if (adv && !options?.omitReportedSettings) {
        if (typeof adv.torch === 'boolean') {
          settings.torch = adv.torch;
        }
        if (typeof adv.zoom === 'number') {
          settings.zoom = adv.zoom;
        }
      }
    }
  );

  const stop = vi.fn();

  const track: CameraTrackLike = {
    kind: 'video',
    readyState: 'live',
    enabled: true,
    stop,
    getCapabilities: () => options?.capabilities ?? {},
    applyConstraints,
    getSettings: () => ({ ...settings }),
  };

  return { track, applyConstraints, stop, settings };
}

describe('packages/camera', () => {
  it('detects torch/zoom capabilities and advertises focusMode/exposureMode only when present', () => {
    const basic = createMockCameraTrack({ capabilities: {} });
    const basicCaps = readCameraCapabilities(basic.track);
    expect(basicCaps).toEqual({ torch: false, zoom: null });
    expect('focusMode' in basicCaps).toBe(false);
    expect('exposureMode' in basicCaps).toBe(false);

    const rich = createMockCameraTrack({
      capabilities: {
        torch: true,
        zoom: { min: 1, max: 5, step: 0.5 },
        focusMode: ['continuous', 'manual'],
        exposureMode: ['continuous'],
      },
    });
    expect(readCameraCapabilities(rich.track)).toEqual({
      torch: true,
      zoom: { min: 1, max: 5, step: 0.5 },
      focusMode: ['continuous', 'manual'],
      exposureMode: ['continuous'],
    });
  });

  it('clamps zoom to device range/step and coalesces rapid slider drags', () => {
    vi.useFakeTimers();
    try {
      expect(clampZoom(0.2, { min: 1, max: 4, step: 0.5 })).toBe(1);
      expect(clampZoom(9.9, { min: 1, max: 4, step: 0.5 })).toBe(4);
      expect(clampZoom(2.26, { min: 1, max: 4, step: 0.5 })).toBe(2.5);

      const sent: number[] = [];
      const coalescer = createZoomCoalescer((v) => sent.push(v), 80);
      coalescer.schedule(1.5);
      coalescer.schedule(2.0);
      coalescer.schedule(2.5);
      coalescer.schedule(3.0);
      expect(sent).toEqual([1.5]);

      vi.advanceTimersByTime(100);
      expect(sent).toEqual([1.5, 3.0]);
      coalescer.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports honest unsupported, unconfirmed, failed, and applied command results', async () => {
    // Torch absent -> unsupported
    const noTorch = createMockCameraTrack({ capabilities: { torch: false } });
    const ctrl1 = new PhoneCameraController({ pairGen: 1, track: noTorch.track });
    const res1 = await ctrl1.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_torch_1',
      pairGen: 1,
      action: 'setTorch',
      enabled: true,
    });
    expect(res1.status).toBe('unsupported');
    expect(res1.reason).toBe('torch_not_supported');

    // Torch supported but getSettings omits torch -> unconfirmed
    const unconfirmedTrack = createMockCameraTrack({
      capabilities: { torch: true },
      omitReportedSettings: true,
    });
    const ctrl2 = new PhoneCameraController({ pairGen: 1, track: unconfirmedTrack.track });
    const res2 = await ctrl2.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_torch_2',
      pairGen: 1,
      action: 'setTorch',
      enabled: true,
    });
    expect(res2.status).toBe('unconfirmed');

    // Constraint throws -> failed
    const failingTrack = createMockCameraTrack({
      capabilities: { torch: true, zoom: { min: 1, max: 4, step: 0.5 } },
      failConstraints: true,
    });
    const ctrl3 = new PhoneCameraController({ pairGen: 1, track: failingTrack.track });
    const res3 = await ctrl3.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_zoom_fail',
      pairGen: 1,
      action: 'setZoom',
      value: 2,
    });
    expect(res3.status).toBe('failed');
    expect(res3.reason).toBe('apply_constraints_failed');
  });

  it('rejects duplicate shutter reqId, stale pairGen, paused commands, and forces torch OFF on pause/background/revoke', async () => {
    const mock = createMockCameraTrack({
      capabilities: { torch: true, zoom: { min: 1, max: 4, step: 0.5 } },
      initialSettings: { torch: false, zoom: 1 },
    });
    const ctrl = new PhoneCameraController({ pairGen: 2, track: mock.track });

    // Stale pairGen rejected
    const stale = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_stale',
      pairGen: 1,
      action: 'shutter',
    });
    expect(stale.status).toBe('failed');
    expect(stale.reason).toBe('stale_pair_gen');

    // Shutter succeeds once, duplicate reqId rejected
    const firstShutter = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_shutter_dup',
      pairGen: 2,
      action: 'shutter',
    });
    expect(firstShutter.status).toBe('applied');
    expect(firstShutter.frameStub?.width).toBe(1280);

    const dupShutter = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_shutter_dup',
      pairGen: 2,
      action: 'shutter',
    });
    expect(dupShutter.status).toBe('failed');
    expect(dupShutter.reason).toBe('duplicate_req_id');

    // Turn torch ON, then pause -> torch MUST be forced OFF and shutter rejected while paused
    const torchOn = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_torch_on',
      pairGen: 2,
      action: 'setTorch',
      enabled: true,
    });
    expect(torchOn.status).toBe('applied');
    expect(mock.settings.torch).toBe(true);

    await ctrl.setPaused(true);
    expect(mock.settings.torch).toBe(false);
    expect(mock.track.enabled).toBe(false);

    const whilePaused = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_shutter_paused',
      pairGen: 2,
      action: 'shutter',
    });
    expect(whilePaused.status).toBe('failed');
    expect(whilePaused.reason).toBe('camera_paused');

    // Resume, turn torch ON, simulate backgrounding -> torch OFF & paused
    await ctrl.setPaused(false);
    await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_torch_on2',
      pairGen: 2,
      action: 'setTorch',
      enabled: true,
    });
    expect(mock.settings.torch).toBe(true);

    await ctrl.handleVisibilityHidden();
    expect(mock.settings.torch).toBe(false);
    expect(ctrl.isPaused()).toBe(true);

    // Revoke stops track and rejects further commands
    await ctrl.revoke();
    expect(mock.stop).toHaveBeenCalledTimes(1);
    const afterRevoke = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_after_revoke',
      pairGen: 2,
      action: 'shutter',
    });
    expect(afterRevoke.status).toBe('failed');
    expect(afterRevoke.reason).toBe('companion_revoked');
  });

  it('forces torch OFF, disables camera track, and blocks shutter/torch when entering Sketch Pad mode', async () => {
    const mock = createMockCameraTrack({
      capabilities: { torch: true, zoom: { min: 1, max: 4, step: 0.5 } },
      initialSettings: { torch: false, zoom: 1 },
    });
    const ctrl = new PhoneCameraController({ pairGen: 5, track: mock.track });

    // Turn torch ON in camera mode
    const torchOn = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_sketch_torch_on',
      pairGen: 5,
      action: 'setTorch',
      enabled: true,
    });
    expect(torchOn.status).toBe('applied');
    expect(mock.settings.torch).toBe(true);

    // Switch to Sketch Mode -> torch MUST be forced OFF and track disabled
    const toSketch = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_to_sketch',
      pairGen: 5,
      action: 'setMode',
      mode: 'sketch',
    });
    expect(toSketch.status).toBe('applied');
    expect(toSketch.settings.mode).toBe('sketch');
    expect(mock.settings.torch).toBe(false);
    expect(mock.track.enabled).toBe(false);
    expect(ctrl.getMode()).toBe('sketch');

    // Shutter and torch-on must be rejected while in sketch mode
    const shutterInSketch = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_shutter_sketch',
      pairGen: 5,
      action: 'shutter',
    });
    expect(shutterInSketch.status).toBe('failed');
    expect(shutterInSketch.reason).toBe('sketch_mode_active');

    const torchInSketch = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_torch_sketch',
      pairGen: 5,
      action: 'setTorch',
      enabled: true,
    });
    expect(torchInSketch.status).toBe('failed');
    expect(torchInSketch.reason).toBe('sketch_mode_active');

    // Switch back to camera mode -> track re-enabled (torch remains OFF)
    const toCamera = await ctrl.handleCommand({
      v: 1,
      type: 'command',
      reqId: 'req_to_camera',
      pairGen: 5,
      action: 'setMode',
      mode: 'camera',
    });
    expect(toCamera.status).toBe('applied');
    expect(toCamera.settings.mode).toBe('camera');
    expect(mock.track.enabled).toBe(true);
    expect(mock.settings.torch).toBe(false);
  });
});

describe('live desk and recovery', () => {
  const setup = () => {
    const mock = createMockCameraTrack({ capabilities: { torch: true } });
    const controller = new PhoneCameraController({ pairGen: 3, track: mock.track });
    let n = 0;
    const send = (action: object, extra: object = {}) =>
      controller.handleCommand(
        JSON.stringify({ v: 1, type: 'command', reqId: `req_${(n += 1)}`, pairGen: 3, ...action, ...extra })
      );
    return { ...mock, controller, send };
  };
  const start = { action: 'setLiveDesk', enabled: true };

  it('never starts live and starts only on an explicit command', async () => {
    const { controller, send } = setup();
    expect(controller.isLive()).toBe(false);
    expect((await send(start)).settings.live).toBe(true);
  });

  it.each([
    ['Stop', { action: 'setLiveDesk', enabled: false }],
    ['Sketch Pad', { action: 'setMode', mode: 'sketch' }],
  ])('%s ends live and turns the torch off', async (_name, command) => {
    const { controller, send, settings } = setup();
    await send(start);
    await send({ action: 'setTorch', enabled: true });
    expect(settings.torch).toBe(true);
    const result = await send(command);
    expect(result.settings).toMatchObject({ live: false, torch: false });
    expect(controller.isLive()).toBe(false);
  });

  it('pausing, backgrounding and revoking end live, and resuming does not restart it', async () => {
    for (const stop of ['pause', 'hide', 'revoke'] as const) {
      const { controller, send, track } = setup();
      await send(start);
      if (stop === 'pause') await controller.setPaused(true);
      if (stop === 'hide') await controller.handleVisibilityHidden();
      if (stop === 'revoke') await controller.revoke();
      expect(controller.isLive()).toBe(false);
      expect(track.enabled).toBe(false);
      expect((await send(start)).status).toBe('failed');
      await controller.setPaused(false);
      expect(controller.isLive()).toBe(false);
    }
  });

  it('discards commands queued before an interruption and accepts new ones', async () => {
    const { controller, send } = setup();
    const { epoch } = controller.getSettingsSnapshot();
    await controller.handleVisibilityHidden();
    await controller.setPaused(false);
    for (const command of [{ action: 'shutter' }, start, { action: 'setTorch', enabled: true }]) {
      expect(await send(command, { epoch })).toMatchObject({ status: 'failed', reason: 'stale_command' });
    }
    expect(controller.isLive()).toBe(false);
    const fresh = controller.getSettingsSnapshot().epoch;
    expect(await send({ action: 'shutter' }, { epoch: fresh })).toMatchObject({ status: 'applied' });
    expect(await send({ action: 'shutter' }, { epoch: fresh, pairGen: 2 })).toMatchObject({ status: 'failed' });
  });

  it('keeps a reopened camera off until the student resumes it', async () => {
    const { controller } = setup();
    await controller.handleVisibilityHidden();
    const { track } = createMockCameraTrack();
    controller.replaceTrack(track);
    expect(track.enabled).toBe(false);
    await controller.setPaused(false);
    expect(track.enabled).toBe(true);
    expect(controller.capabilities.torch).toBe(false);
  });
});
