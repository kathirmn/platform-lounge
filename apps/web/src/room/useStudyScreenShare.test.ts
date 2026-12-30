import { describe, expect, it } from 'vitest';
import { shouldReleaseStudyScreenShare } from './useStudyScreenShare';

describe('Study Mode screen-share mutual exclusion', () => {
  it('keeps local screen share active while in Study Mode, connected, and no Live Desk is active', () => {
    expect(
      shouldReleaseStudyScreenShare({
        localSharing: true,
        isStudyMode: true,
        connected: true,
        liveDeskActive: false,
        presenter: 'peer_host',
        activePeerId: 'peer_host',
      })
    ).toBe(false);
  });

  it('stops screen share when Live Desk starts (mutual exclusion)', () => {
    expect(
      shouldReleaseStudyScreenShare({
        localSharing: true,
        isStudyMode: true,
        connected: true,
        liveDeskActive: true,
        presenter: 'peer_host',
        activePeerId: 'peer_host',
      })
    ).toBe(true);
  });

  it('stops screen share on mode switch, disconnect, or another presenter claiming stage', () => {
    expect(
      shouldReleaseStudyScreenShare({
        localSharing: true,
        isStudyMode: false,
        connected: true,
        liveDeskActive: false,
        presenter: 'peer_host',
        activePeerId: 'peer_host',
      })
    ).toBe(true);

    expect(
      shouldReleaseStudyScreenShare({
        localSharing: true,
        isStudyMode: true,
        connected: false,
        liveDeskActive: false,
        presenter: 'peer_host',
        activePeerId: 'peer_host',
      })
    ).toBe(true);

    expect(
      shouldReleaseStudyScreenShare({
        localSharing: true,
        isStudyMode: true,
        connected: true,
        liveDeskActive: false,
        presenter: 'peer_other',
        activePeerId: 'peer_host',
      })
    ).toBe(true);
  });
});
