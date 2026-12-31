import { expect, it, vi } from 'vitest';
import { FaceLadder, HangoutLink, watchScreen } from './hangout.js';

it('keeps face and featured audio/video off the microphone sender and detaches on native stop', () => {
  function sender() {
    return { replaceTrack: vi.fn(async () => undefined), getParameters: () => ({}) };
  }
  const mic = sender();
  const face = sender();
  const screen = sender();
  const tab = sender();
  const getTransceivers = () => [mic, face, screen, tab].map(sender => ({
    sender, receiver: { track: { kind: sender === mic || sender === tab ? 'audio' : 'video' } },
  }));
  const link = new HangoutLink({ getTransceivers } as unknown as RTCPeerConnection);
  link.bindAnswer();
  const camera = {} as MediaStreamTrack;
  link.setFace(camera, false);
  expect(face.replaceTrack).toHaveBeenLastCalledWith(camera);
  link.sample({ route: 'direct-internet', loss: .04 });
  link.sample({ route: 'direct-internet', loss: .04 });
  expect(face.replaceTrack).toHaveBeenLastCalledWith(null);
  link.setFace(null, true);
  const video = { stop: vi.fn() } as unknown as MediaStreamTrack;
  const audio = { stop: vi.fn() };
  const stream = { getVideoTracks: () => [video], getAudioTracks: () => [audio],
    getTracks: () => [video, audio] } as unknown as MediaStream;
  watchScreen(stream, () => link.setDisplay(null));
  link.setDisplay(stream);
  expect(screen.replaceTrack).toHaveBeenLastCalledWith(video);
  expect(tab.replaceTrack).toHaveBeenLastCalledWith(audio);
  video.onended!(new Event('ended'));
  expect(video.stop).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(screen.replaceTrack).toHaveBeenLastCalledWith(null);
  expect(tab.replaceTrack).toHaveBeenLastCalledWith(null);
  expect(mic.replaceTrack).not.toHaveBeenCalled();
});

it('requires continuous LAN health and backs off before pausing under pressure', () => {
  for (const pressure of [{ limitation: 'cpu' }, { loss: .031 }, { rttMs: 220 }]) {
    const ladder = new FaceLadder();
    const healthy = { route: 'likely-local' as const, loss: 0, rttMs: 10 };
    for (let i = 0; i < 15; i++) expect(ladder.update(healthy, i * 1000)).toBe(360);
    expect(ladder.update(healthy, 15000)).toBe(720);
    expect(ladder.update({ route: 'relayed', ...pressure }, 17000)).toBe(180);
    expect(ladder.update({ route: 'relayed', ...pressure }, 19000)).toBe(0);
    expect(ladder.update(healthy, 21000)).toBe(360);
  }
});

it('lowers quality but never switches video off for bandwidth or freeze reports alone', () => {
  for (const profile of ['standard', 'call'] as const) {
    const ladder = new FaceLadder(profile);
    for (let i = 0; i < 10; i++) {
      const sample = { route: 'unverified' as const, loss: 0, rttMs: 1, limitation: 'bandwidth', freeze: i % 2 === 0 };
      expect(ladder.update(sample, i * 2000)).toBeGreaterThan(0);
    }
  }
});
