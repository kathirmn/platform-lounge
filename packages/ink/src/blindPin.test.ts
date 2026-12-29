import { describe, expect, it } from 'vitest';
import {
  BlindPinStore,
  INK_PROTOCOL_VERSION,
  parseBlindPinMessage,
  type SharedPageMeta,
} from './index.js';

describe('packages/ink Blind Pin protocol & zero-leak store (Phase 4C)', () => {
  const pageRev1: SharedPageMeta = {
    roomEpoch: 'ROOM99',
    pageId: 'page_abc',
    pageRevision: 1,
    width: 1200,
    height: 800,
    orientation: 0,
  };

  it('locks public ink during collecting, emits zero coordinates/text pre-reveal, and rejects forged/stale reveals', () => {
    const hostStore = new BlindPinStore();
    const guestStore = new BlindPinStore();
    hostStore.setActivePage(pageRev1);
    guestStore.setActivePage(pageRev1);

    // Normal mode: public ink is NOT locked.
    expect(hostStore.isPublicInkLocked()).toBe(false);

    const startMsg = {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-round-start' as const,
      roomEpoch: 'ROOM99',
      pageId: 'page_abc',
      pageRevision: 1,
      roundId: 'rnd_001',
      hostPeerId: 'peer_host',
      participants: ['peer_host', 'peer_guest'],
    };

    // Non-host cannot start a round.
    expect(guestStore.applyRoundStart(startMsg, 'peer_guest')).toBe(false);
    expect(hostStore.applyRoundStart(startMsg, 'peer_host')).toBe(true);
    expect(guestStore.applyRoundStart(startMsg, 'peer_host')).toBe(true);

    expect(hostStore.isPublicInkLocked()).toBe(true);
    expect(guestStore.isPublicInkLocked()).toBe(true);

    // Guest records private pin + line text locally; status message MUST NOT contain them.
    guestStore.updateLocalDraft({
      pin: { x: 0.42, y: 0.67 },
      lineText: 'Line 3 secret guess',
      unsure: true,
    });

    // Cannot build answer before reveal!
    expect(guestStore.buildLocalAnswerMessage('peer_guest')).toBeNull();

    const statusMsg = guestStore.lockLocalStatus('peer_guest', 'ready');
    expect(statusMsg).not.toBeNull();
    const serializedStatus = JSON.stringify(statusMsg);
    expect(serializedStatus).not.toContain('0.42');
    expect(serializedStatus).not.toContain('Line 3');
    expect(statusMsg!.status).toBe('ready');

    // Parser rejects any blind-status carrying extra guess fields.
    expect(
      parseBlindPinMessage(
        JSON.stringify({ ...statusMsg, pin: { x: 0.42, y: 0.67 } })
      )
    ).toBeNull();

    // Host applies guest status.
    expect(hostStore.applyPeerStatus(statusMsg!, 'peer_guest')).toBe(true);

    // Early blind-answer before reveal is rejected.
    expect(
      hostStore.applyRevealedAnswer(
        {
          v: INK_PROTOCOL_VERSION,
          type: 'blind-answer',
          roomEpoch: 'ROOM99',
          pageId: 'page_abc',
          pageRevision: 1,
          roundId: 'rnd_001',
          peerId: 'peer_guest',
          lineText: 'early leak',
        },
        'peer_guest'
      )
    ).toBe(false);

    // Non-host reveal is rejected.
    const forgedReveal = {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-reveal' as const,
      roomEpoch: 'ROOM99',
      pageId: 'page_abc',
      pageRevision: 1,
      roundId: 'rnd_001',
      hostPeerId: 'peer_host',
      missingPeerIds: [],
    };
    expect(hostStore.applyReveal(forgedReveal, 'peer_guest')).toBe(false);
    // Stale roundId reveal is rejected.
    expect(
      hostStore.applyReveal({ ...forgedReveal, roundId: 'rnd_old' }, 'peer_host')
    ).toBe(false);
    // Stale pageRevision reveal is rejected.
    expect(
      hostStore.applyReveal({ ...forgedReveal, pageRevision: 2 }, 'peer_host')
    ).toBe(false);

    // Valid host reveal succeeds and unlocks answer emission.
    expect(hostStore.applyReveal(forgedReveal, 'peer_host')).toBe(true);
    expect(guestStore.applyReveal(forgedReveal, 'peer_host')).toBe(true);
    expect(hostStore.isPublicInkLocked()).toBe(false);

    const guestAnswer = guestStore.buildLocalAnswerMessage('peer_guest');
    expect(guestAnswer).not.toBeNull();
    expect(guestAnswer!.lineText).toBe('Line 3 secret guess');
    expect(hostStore.applyRevealedAnswer(guestAnswer!, 'peer_guest')).toBe(true);
    expect(hostStore.getRound()?.revealedAnswers['peer_guest']?.lineText).toBe(
      'Line 3 secret guess'
    );
  });

  it('marks disconnected peer as Missing answer, isolates late joiners, and clears stale state on retake', () => {
    const store = new BlindPinStore();
    store.setActivePage(pageRev1);
    store.applyRoundStart(
      {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-round-start',
        roomEpoch: 'ROOM99',
        pageId: 'page_abc',
        pageRevision: 1,
        roundId: 'rnd_002',
        hostPeerId: 'peer_host',
        participants: ['peer_host', 'peer_dropped'],
      },
      'peer_host'
    );

    // Late joiner cannot lock status or emit an answer.
    expect(store.lockLocalStatus('peer_late', 'ready')).toBeNull();

    // Disconnected peer is tracked and shown explicitly as 'missing' on reveal.
    store.lockLocalStatus('peer_host', 'ready');
    expect(store.markPeerDisconnected('peer_dropped')).toBe(true);
    expect(store.getPendingOrDisconnectedPeers()).toEqual(['peer_dropped']);

    expect(
      store.applyReveal(
        {
          v: INK_PROTOCOL_VERSION,
          type: 'blind-reveal',
          roomEpoch: 'ROOM99',
          pageId: 'page_abc',
          pageRevision: 1,
          roundId: 'rnd_002',
          hostPeerId: 'peer_host',
          missingPeerIds: ['peer_dropped'],
        },
        'peer_host'
      )
    ).toBe(true);
    expect(store.getRound()?.revealedAnswers['peer_dropped']?.state).toBe('missing');

    // Retake / new page revision cancels round and wipes stale local draft.
    store.setActivePage({ ...pageRev1, pageId: 'page_new', pageRevision: 2 });
    expect(store.getRound()).toBeNull();
    expect(store.getLocalDraft().pin).toBeUndefined();
    expect(store.getLocalDraft().lineText).toBeUndefined();
  });
});
