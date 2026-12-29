import { expect, it, vi } from 'vitest';
import { allLocal, classifyRoute } from './routeClassifier.js';
import { inspectStats, monitorLink } from './monitor.js';

const host = (address: string) => ({ address, candidateType: 'host' });
const local = host('192.168.1.2');
const remote = host('192.168.1.3');

it('requires low RTT and compatible visible RFC1918 or ULA hosts', () => {
  expect(classifyRoute(local, remote, 4)).toBe('likely-local');
  expect(classifyRoute(host('fd01:2::1'), host('fd01:2::2'), 6)).toBe('likely-local');
  expect(classifyRoute(local, remote, 85)).toBe('unverified');
  expect(classifyRoute(local, remote)).toBe('unverified');
  for (const other of [host('abc.local'), host(''), host('10.1.1.2'), host('192.168.2.3'),
    { ...remote, networkType: 'vpn' }, { ...remote, vpn: true }, undefined]) {
    expect(classifyRoute(local, other, 3)).toBe('unverified');
  }
});

it('checks both candidates and hides mixed or incomplete room badges', () => {
  expect(classifyRoute({ ...local, candidateType: 'srflx' }, remote)).toBe('direct-internet');
  expect(classifyRoute(local, { ...remote, candidateType: 'prflx' })).toBe('direct-internet');
  expect(classifyRoute(local, { candidateType: 'relay' })).toBe('relayed');
  expect(classifyRoute({ candidateType: 'relay' }, remote)).toBe('relayed');
  expect(allLocal(['likely-local', 'likely-local'])).toBe(true);
  expect(allLocal(['likely-local', 'direct-internet'])).toBe(false);
  expect(allLocal(['likely-local', undefined])).toBe(false);
  expect(allLocal([])).toBe(false);
});

it('follows only the selected pair and measures interval loss, freezes and CPU limits', () => {
  const report = (n: number) => new Map<string, unknown>([
    ['t', { type: 'transport', selectedCandidatePairId: 'pair' }],
    ['pair', { type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r',
      currentRoundTripTime: 0.005 }],
    ['l', { type: 'local-candidate', ...local }],
    ['r', { type: 'remote-candidate', ...remote }],
    ['i', { id: 'i', type: 'inbound-rtp', packetsReceived: n * 95, packetsLost: n * 5, freezeCount: n }],
    ['o', { type: 'outbound-rtp', qualityLimitationReason: 'cpu' }],
  ]) as unknown as RTCStatsReport;
  expect(inspectStats(report(2), report(1))).toEqual({
    route: 'likely-local', loss: 0.05, freeze: true, rttMs: 5, limitation: 'cpu',
  });
});

it('samples a connected peer even with stale ICE state, reacts to handoffs and stops on close', async () => {
  vi.useFakeTimers();
  const transport = new EventTarget();
  const data = new Map<string, unknown>([
    ['t', { type: 'transport', selectedCandidatePairId: 'pair' }],
    ['pair', { type: 'candidate-pair', localCandidateId: 'l', remoteCandidateId: 'r',
      currentRoundTripTime: 0.005, state: 'succeeded' }],
    ['l', { type: 'local-candidate', ...local }],
    ['r', { type: 'remote-candidate', ...remote }],
  ]);
  const pc = Object.assign(new EventTarget(), {
    sctp: { transport: { iceTransport: transport } },
    connectionState: 'connected', iceConnectionState: 'new',
    getStats: vi.fn(async () => data),
  });
  const notify = vi.fn();
  const stop = monitorLink(pc as unknown as RTCPeerConnection, notify);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenLastCalledWith({ route: 'likely-local', rttMs: 5 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(pc.getStats).toHaveBeenCalledTimes(2);
    data.delete('r');
    transport.dispatchEvent(new Event('selectedcandidatepairchange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenLastCalledWith({ route: 'unverified', rttMs: 5 });
    pc.dispatchEvent(new Event('iceconnectionstatechange'));
    window.dispatchEvent(new Event('online'));
    expect(pc.getStats).toHaveBeenCalledTimes(5);
    stop();
    await vi.advanceTimersByTimeAsync(4000);
    expect(pc.getStats).toHaveBeenCalledTimes(5);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
