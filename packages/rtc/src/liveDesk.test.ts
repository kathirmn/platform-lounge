import { describe, expect, it, vi } from 'vitest';
import { adaptPreview, type LinkSample } from './lanTurbo.js';
import {
  LIVE_DESK_LEVELS,
  LiveDeskBroadcaster,
  LiveDeskLadder,
  liveDeskConstraints,
  type LiveDeskLink,
} from './liveDesk.js';

const good: LinkSample = { route: 'likely-local', loss: 0, limitation: 'none' };
const lossy: LinkSample = { ...good, loss: 0.08 };
const feed = (ladder: LiveDeskLadder, sample: LinkSample, times: number) => {
  for (let i = 0; i < times; i += 1) ladder.update(sample);
  return ladder.current();
};
const makeLink = () => ({
  setLiveDeskTrack: vi.fn<LiveDeskLink['setLiveDeskTrack']>(async () => undefined),
  setLiveDeskQuality: vi.fn<LiveDeskLink['setLiveDeskQuality']>(async () => undefined),
});
const makeTrack = (kind = 'video') =>
  ({ kind, contentHint: '', enabled: true, stop: vi.fn() }) as unknown as MediaStreamTrack;

describe('LiveDeskLadder', () => {
  it('stays within 5-10 fps and 1080p at every level', () => {
    for (const level of LIVE_DESK_LEVELS) {
      expect(level.fps).toBeGreaterThanOrEqual(5);
      expect(level.fps).toBeLessThanOrEqual(10);
      const { frameRate, height } = liveDeskConstraints(level.height);
      expect((frameRate as ConstrainDoubleRange).max).toBeLessThanOrEqual(10);
      expect((height as ConstrainULongRange).max).toBeLessThanOrEqual(1080);
    }
  });

  it('starts at 720p and reaches 1080p only on a healthy local path', () => {
    const local = new LiveDeskLadder();
    expect(local.current()?.height).toBe(720);
    expect(feed(local, good, 4)?.height).toBe(720);
    expect(feed(local, good, 1)?.height).toBe(1080);
    expect(feed(new LiveDeskLadder(), { ...good, route: 'direct' }, 60)?.height).toBe(720);
    expect(feed(new LiveDeskLadder(), { ...good, route: 'relayed' }, 60)).toEqual(LIVE_DESK_LEVELS[1]);
  });

  it('ignores one bad sample, then steps down and finally pauses for good', () => {
    const ladder = new LiveDeskLadder();
    expect(feed(ladder, lossy, 1)?.fps).toBe(10);
    expect(feed(ladder, lossy, 1)).toEqual(LIVE_DESK_LEVELS[1]);
    expect(feed(ladder, lossy, 2)).toEqual(LIVE_DESK_LEVELS[0]);
    expect(feed(ladder, lossy, 2)).toBeNull();
    expect(feed(ladder, good, 60)).toBeNull();
  });

  it('steps down on CPU pressure and more slowly on a weak upload', () => {
    expect(feed(new LiveDeskLadder(), { ...good, limitation: 'cpu' }, 2)).toEqual(LIVE_DESK_LEVELS[1]);
    const weak = { ...good, limitation: 'bandwidth' };
    expect(feed(new LiveDeskLadder(), weak, 3)).toEqual(LIVE_DESK_LEVELS[2]);
    expect(feed(new LiveDeskLadder(), weak, 4)).toEqual(LIVE_DESK_LEVELS[1]);
  });
});

describe('LiveDeskBroadcaster', () => {
  it('asks for detail and refuses audio', () => {
    const broadcaster = new LiveDeskBroadcaster(vi.fn());
    const track = makeTrack();
    broadcaster.start(track);
    expect(track.contentHint).toBe('detail');
    expect(() => broadcaster.start(makeTrack('audio'))).toThrow();
  });

  it('adapts and pauses only the weak link', () => {
    const onStatus = vi.fn();
    const broadcaster = new LiveDeskBroadcaster(onStatus);
    const [weak, strong] = [makeLink(), makeLink()];
    broadcaster.start(makeTrack());
    broadcaster.addLink('peer_a', weak);
    broadcaster.addLink('peer_b', strong);
    for (let i = 0; i < 6; i += 1) broadcaster.sample('peer_a', lossy);
    expect(weak.setLiveDeskQuality).toHaveBeenLastCalledWith(LIVE_DESK_LEVELS[0]);
    expect(weak.setLiveDeskTrack).toHaveBeenLastCalledWith(null);
    expect(strong.setLiveDeskTrack).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenLastCalledWith({
      pausedPeerIds: ['peer_a'], allPaused: false, captureHeight: 720,
    });
    for (let i = 0; i < 6; i += 1) broadcaster.sample('peer_b', lossy);
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ allPaused: true }));
  });

  it('detaches the camera from every classmate synchronously on stop', () => {
    const broadcaster = new LiveDeskBroadcaster(vi.fn());
    const links = [makeLink(), makeLink(), makeLink()];
    const track = makeTrack();
    broadcaster.start(track);
    links.forEach((link, i) => broadcaster.addLink(`peer_${i}`, link));
    broadcaster.stop();
    expect(track.stop).toHaveBeenCalledTimes(1);
    for (const link of links) expect(link.setLiveDeskTrack).toHaveBeenLastCalledWith(null);
    expect(broadcaster.isLive()).toBe(false);
    // Nothing restarts it: not a late joiner and not a late sample.
    const late = makeLink();
    broadcaster.addLink('peer_late', late);
    broadcaster.sample('peer_0', good);
    expect(late.setLiveDeskTrack).not.toHaveBeenCalled();
    expect(links[0]!.setLiveDeskTrack).toHaveBeenCalledTimes(2);
  });
});

it('switches phone capture between the smooth preview and 5-10 fps live desk', async () => {
  const applyConstraints = vi.fn<(limits: MediaTrackConstraints) => Promise<void>>(async () => undefined);
  const track = { enabled: true, getConstraints: () => ({}), applyConstraints } as unknown as MediaStreamTrack;
  const adapt = adaptPreview(track);
  adapt.setLive(true);
  await vi.waitFor(() => expect(applyConstraints).toHaveBeenCalledTimes(1));
  expect(applyConstraints.mock.lastCall![0].frameRate).toEqual({ ideal: 10, max: 10 });
  await Promise.resolve();
  adapt.setLive(false);
  await vi.waitFor(() => expect(applyConstraints).toHaveBeenCalledTimes(2));
  expect((applyConstraints.mock.lastCall![0].frameRate as ConstrainDoubleRange).max).toBeGreaterThan(10);
});
