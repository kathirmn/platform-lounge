import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import type { DeckPageView } from '../room/useStudyRoomRtc';
import { createMemoryVault } from './db';
import { buildSanitizedVaultDeck, sanitizeVaultText } from './sanitize';
import { VaultDeckViewer } from './VaultDeckViewer';

function makeSamplePage(overrides?: Partial<DeckPageView>): DeckPageView {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  return {
    pageId: 'room-page-1',
    position: 0,
    meta: {
      roomEpoch: 'epoch-secret-999',
      pageId: 'room-page-1',
      pageRevision: 3,
      width: 800,
      height: 600,
      orientation: 0,
    },
    image: {
      pageId: 'room-page-1',
      mimeType: 'image/png',
      bytes,
      objectUrl: 'blob:ephemeral-room-url',
      sha256: 'deadbeef',
      byteLength: bytes.byteLength,
      receivedAt: 1700000000000,
    },
    strokes: [
      {
        strokeId: 'stroke-1',
        authorPeerId: 'peer_secret_host_123',
        tool: 'pen',
        color: '#2563eb',
        widthNorm: 0.008,
        points: [
          { x: 0.1, y: 0.2 },
          { x: 0.4, y: 0.5 },
        ],
        createdAt: 1700000001000,
      },
    ],
    summary: {
      correction: 'HostAlice fixed sign in /room/XY99ZZ#supersecretinvite123456',
      explanation: 'See https://example.com/private and turn:relay.example:3478 with GuestBob',
      resolution: 'group-answer',
      followUpQuestion: 'What is -(-4)?',
      followUpAnswer: '4',
    },
    ...overrides,
  };
}

describe('Phase 7B — Offline Study Vault', () => {
  it('sanitizes URLs, room links, secrets, TURN URIs, and forbidden tokens', () => {
    const cleaned = sanitizeVaultText(
      'Check https://evil.test/x /room/AB12CD#secretToken123456 turn:relay.cf:3478 HostAlice GuestBob AB12CD',
      ['HostAlice', 'GuestBob', 'AB12CD', 'secretToken123456']
    );
    expect(cleaned).not.toContain('https://');
    expect(cleaned).not.toContain('/room/');
    expect(cleaned).not.toContain('secretToken123456');
    expect(cleaned).not.toContain('turn:');
    expect(cleaned).not.toContain('HostAlice');
    expect(cleaned).not.toContain('GuestBob');
    expect(cleaned).not.toContain('AB12CD');
  });

  it('builds a sanitized deck record excluding peer IDs, room codes, nicknames, secrets, and raw Blind Pin guesses', () => {
    const page1 = makeSamplePage();
    const page2 = makeSamplePage({
      pageId: 'room-page-2',
      position: 1,
      summary: {
        correction: 'Second page agreed fix',
        explanation: 'Factor before canceling.',
        resolution: 'unresolved',
        followUpQuestion: '',
        followUpAnswer: '',
      },
    });
    const unloadedPage = makeSamplePage({ pageId: 'missing-page', image: null });

    const deck = buildSanitizedVaultDeck({
      pages: [page1, page2, unloadedPage],
      forbiddenTokens: [
        'XY99ZZ',
        'HostAlice',
        'GuestBob',
        'supersecretinvite123456',
        'session_tok_secret_987',
      ],
    });

    expect(deck).not.toBeNull();
    expect(deck!.pageCount).toBe(2);
    expect(deck!.pages).toHaveLength(2);
    expect(deck!.pages[0]!.pageId).toBe('saved_p1');
    expect(deck!.pages[1]!.pageId).toBe('saved_p2');
    expect(deck!.pages[0]!.imageBlob).toBeInstanceOf(Blob);

    const serialized = JSON.stringify({
      ...deck,
      pages: deck!.pages.map((p) => ({ ...p, imageBlob: '[blob]' })),
    });
    for (const forbidden of [
      'XY99ZZ',
      'HostAlice',
      'GuestBob',
      'supersecretinvite123456',
      'session_tok_secret_987',
      'peer_secret_host_123',
      'epoch-secret-999',
      'https://example.com',
      'turn:relay.example',
      'authorPeerId',
      'blindRound',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('supports save, list, open, single delete, and wipe-all in the vault adapter', async () => {
    const vault = createMemoryVault();
    const deckA = buildSanitizedVaultDeck({ title: 'Algebra Set A', pages: [makeSamplePage()] })!;
    const deckB = buildSanitizedVaultDeck({ title: 'Calculus Set B', pages: [makeSamplePage()] })!;

    await vault.saveDeck(deckA);
    await vault.saveDeck(deckB);

    const list1 = await vault.listDecks();
    expect(list1).toHaveLength(2);
    expect(list1.map((d) => d.title).sort()).toEqual(['Algebra Set A', 'Calculus Set B']);

    const loadedA = await vault.getDeck(deckA.vaultId);
    expect(loadedA?.title).toBe('Algebra Set A');
    expect(loadedA?.pages[0]?.strokes).toHaveLength(1);

    await vault.deleteDeck(deckA.vaultId);
    const list2 = await vault.listDecks();
    expect(list2).toHaveLength(1);
    expect(list2[0]!.vaultId).toBe(deckB.vaultId);

    await vault.wipeAll();
    const list3 = await vault.listDecks();
    expect(list3).toHaveLength(0);
    expect(await vault.getDeck(deckB.vaultId)).toBeNull();
  });

  it('deterministically revokes Object URLs when VaultDeckViewer unmounts', async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:vault-test-${created.length + 1}`;
      created.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revoked.push(u);
    });

    try {
      const deck = buildSanitizedVaultDeck({
        title: 'Offline Viewer Test',
        pages: [makeSamplePage()],
      })!;
      const onClose = vi.fn();
      const onDelete = vi.fn();
      const { getByTestId, unmount } = render(
        createElement(VaultDeckViewer, { deck, onClose, onDelete })
      );

      await waitFor(() => {
        expect(created).toHaveLength(1);
      });

      // Open Notes panel (collapsed on narrow viewports) and toggle follow-up answer offline.
      fireEvent.click(getByTestId('vault-toggle-notes'));
      fireEvent.click(getByTestId('vault-toggle-answer'));
      expect(getByTestId('vault-followup-answer').textContent).toContain('4');

      unmount();
      expect(revoked).toEqual(created);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
