import { classifyRoute, type Candidate } from './routeClassifier.js';
import type { LinkSample } from './lanTurbo.js';

interface Stat extends RTCStats, Candidate {
  state?: string;
  selectedCandidatePairId?: string;
  localCandidateId?: string;
  remoteCandidateId?: string;
  currentRoundTripTime?: number;
  packetsReceived?: number;
  packetsLost?: number;
  fractionLost?: number;
  freezeCount?: number;
  qualityLimitationReason?: string;
}

export function inspectStats(report: RTCStatsReport, previous?: RTCStatsReport): LinkSample {
  const selected = new Set<string>();
  const sample: LinkSample = { route: 'unverified' };
  report.forEach((row: Stat) => {
    if (row.type === 'transport') selected.add(row.selectedCandidatePairId ?? '');
    if (row.type === 'outbound-rtp' && row.qualityLimitationReason &&
        (!sample.limitation || sample.limitation === 'none' || row.qualityLimitationReason === 'cpu')) {
      sample.limitation = row.qualityLimitationReason;
    }
    if (row.type !== 'inbound-rtp' && row.type !== 'remote-inbound-rtp') return;
    const last: Stat | undefined = previous?.get(row.id);
    if ((row.freezeCount ?? 0) > (last?.freezeCount ?? 0)) sample.freeze = true;
    let loss = row.fractionLost;
    if (last && row.packetsReceived !== undefined && row.packetsLost !== undefined &&
        last.packetsReceived !== undefined && last.packetsLost !== undefined) {
      const lost = Math.max(0, row.packetsLost - last.packetsLost);
      const total = row.packetsReceived - last.packetsReceived + lost;
      if (total > 0) loss = lost / total;
    }
    if (loss !== undefined && loss >= 0) sample.loss = Math.max(loss, sample.loss ?? 0);
  });
  const id = [...selected][0];
  if (!id || selected.size !== 1) return sample;
  const pair: Stat | undefined = report.get(id);
  if (pair?.type !== 'candidate-pair' || (pair.state && pair.state !== 'succeeded')) return sample;
  const local: Stat | undefined = report.get(pair.localCandidateId ?? '');
  const remote: Stat | undefined = report.get(pair.remoteCandidateId ?? '');
  if (pair.currentRoundTripTime !== undefined) sample.rttMs = pair.currentRoundTripTime * 1000;
  sample.route = classifyRoute(
    local?.type === 'local-candidate' ? local : undefined,
    remote?.type === 'remote-candidate' ? remote : undefined,
    sample.rttMs
  );
  return sample;
}

export function monitorLink(pc: RTCPeerConnection, notify: (sample: LinkSample) => void) {
  let previous: RTCStatsReport | undefined;
  let transport: RTCIceTransport | undefined;
  let generation = 0;
  let stopped = false;
  let awaitingStats = false;
  const network = (navigator as Navigator & { connection?: EventTarget }).connection;
  const reset = () => {
    previous = undefined;
    notify({ route: 'unverified' });
    void poll();
  };
  async function poll() {
    if (awaitingStats) notify({ route: 'unverified' });
    awaitingStats = true;
    const token = ++generation;
    const next = pc.sctp?.transport.iceTransport ?? pc.getSenders()[0]?.transport?.iceTransport;
    if (transport !== next) {
      transport?.removeEventListener('selectedcandidatepairchange', reset);
      transport = next;
      transport?.addEventListener('selectedcandidatepairchange', reset);
    }
    try {
      const stats = await pc.getStats();
      if (stopped || token !== generation) return;
      // Chromium can keep iceConnectionState at "new" on a working bundled
      // transport. Require a selected pair and reject explicit failure on either state.
      const failed = ['failed', 'closed', 'disconnected'];
      const sample = inspectStats(stats, previous);
      if (failed.includes(pc.iceConnectionState) || failed.includes(pc.connectionState) ||
          (pc.connectionState !== 'connected' && !['connected', 'completed'].includes(pc.iceConnectionState))) {
        sample.route = 'unverified';
      }
      notify(sample);
      previous = stats;
    } catch {
      if (!stopped && token === generation) notify({ route: 'unverified' });
    } finally {
      if (token === generation) awaitingStats = false;
    }
  }
  pc.addEventListener('iceconnectionstatechange', reset);
  pc.addEventListener('connectionstatechange', reset);
  network?.addEventListener('change', reset);
  window.addEventListener('online', reset);
  window.addEventListener('offline', reset);
  const timer = setInterval(poll, 2000);
  void poll();
  return () => {
    stopped = true;
    clearInterval(timer);
    pc.removeEventListener('iceconnectionstatechange', reset);
    pc.removeEventListener('connectionstatechange', reset);
    transport?.removeEventListener('selectedcandidatepairchange', reset);
    network?.removeEventListener('change', reset);
    window.removeEventListener('online', reset);
    window.removeEventListener('offline', reset);
  };
}
