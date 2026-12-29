import { expect, it, vi } from 'vitest';
import { adaptPreview, PreviewLadder, type LinkSample } from './lanTurbo.js';

const healthy: LinkSample = { route: 'likely-local', rttMs: 7, loss: 0.001 };

it('requires 15 continuous healthy seconds and backs off on loss, CPU and freeze', () => {
  for (const pressure of [{loss: 0.031}, {limitation: 'cpu'}, {freeze: true}]) {
    const ladder = new PreviewLadder();
    for (let t = 0; t < 15000; t += 2000) expect(ladder.update(healthy, t)).toBe(720);
    expect(ladder.update(healthy, 15000)).toBe(1080);
    expect(ladder.update({ ...healthy, ...pressure }, 17000)).toBe(720);
    expect(ladder.update({ ...healthy, ...pressure }, 19000)).toBe(360);
  }
});

it('resets the upgrade interval on missing evidence, sampling gaps or route changes', () => {
  const ladder = new PreviewLadder();
  for (let t = 0; t <= 14000; t += 2000) ladder.update(healthy, t);
  expect(ladder.update({ route: 'unverified' }, 15000)).toBe(720);
  expect(ladder.update(healthy, 16000)).toBe(720);
  expect(ladder.update(healthy, 41000)).toBe(720);
});

it('drops optional face video before adjusting preview and never disables voice', () => {
  const voice = { kind: 'audio', enabled: true } as MediaStreamTrack;
  const face = { kind: 'video', enabled: true } as MediaStreamTrack;
  const applyConstraints = vi.fn(async () => { expect(face.enabled).toBe(false); });
  const preview = { enabled: true, getConstraints: () => ({}), applyConstraints } as unknown as MediaStreamTrack;
  adaptPreview(preview, [face, voice])({ ...healthy, loss: 0.1 });
  expect(applyConstraints).toHaveBeenCalledWith(expect.objectContaining({ height: { ideal: 360, max: 360 } }));
  expect(voice.enabled).toBe(true);
});
