import { describe, expect, it } from 'vitest';
import {
  MAX_DECK_PAGES,
  StudyDeck,
  moveItem,
  pageKey,
  parseDeckMessage,
  parsePageKey,
  type InkStroke,
  type SharedPageMeta,
} from './index.js';

const OWNER = 'peer_owner';
const size = { width: 1200, height: 800, orientation: 0 as const };
const meta = (n: number, pageRevision = 1): SharedPageMeta => ({
  roomEpoch: 'ROOM1', pageId: `page_${n}`, pageRevision, ...size,
});
const stroke = (id: string, authorPeerId = OWNER): InkStroke => ({
  strokeId: id, authorPeerId, tool: 'pen', color: '#1d4ed8', width: 0.004, opacity: 1,
  points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }],
} as InkStroke);

function fullDeck(): StudyDeck {
  const deck = new StudyDeck();
  for (let n = 1; n <= MAX_DECK_PAGES; n += 1) {
    expect(deck.add(OWNER, meta(n))).toBe(true);
    draw(deck, n, `stk_${n}`);
  }
  return deck;
}

function draw(deck: StudyDeck, n: number, id: string, author = OWNER): boolean {
  const page = deck.get(`page_${n}`)!;
  return page.ink.applyStrokeCommit({
    v: 1, type: 'stroke-commit', ...page.meta, stroke: stroke(id, author),
  });
}

const ids = (deck: StudyDeck) => deck.list().map((p) => p.meta.pageId);
const ink = (deck: StudyDeck, n: number) =>
  deck.get(`page_${n}`)!.ink.getStrokes().map((s) => s.strokeId);

describe('StudyDeck', () => {
  it('caps the deck at five pages and rejects duplicate page ids', () => {
    const deck = fullDeck();
    expect(deck.add(OWNER, meta(6))).toBe(false);
    expect(ids(deck)).toHaveLength(5);
    const other = new StudyDeck();
    other.add(OWNER, meta(1));
    expect(other.add('peer_other', meta(1))).toBe(false);
  });

  it('reorders and removes pages without touching any ink', () => {
    const deck = fullDeck();
    expect(deck.move(OWNER, 'page_5', -4)).toBe(true);
    expect(ids(deck)).toEqual(['page_5', 'page_1', 'page_2', 'page_3', 'page_4']);
    expect(deck.move(OWNER, 'page_5', -1)).toBe(false);
    expect(deck.remove(OWNER, 'page_2')).toBe(true);
    expect(ids(deck)).toEqual(['page_5', 'page_1', 'page_3', 'page_4']);
    for (const n of [1, 3, 4, 5]) expect(ink(deck, n)).toEqual([`stk_${n}`]);
  });

  it('retaking the middle page bumps and clears only that page', () => {
    const deck = fullDeck();
    for (const n of [2, 3]) {
      const page = deck.get(`page_${n}`)!;
      page.blind.applySummaryUpdate({
        v: 1, type: 'blind-summary-update', ...page.meta,
        summary: { correction: `fix ${n}`, explanation: '', resolution: 'group-answer', followUpQuestion: '', followUpAnswer: '' },
      });
      page.blind.applyRoundStart({
        v: 1, type: 'blind-round-start', ...page.meta,
        roundId: `rnd_${n}`, hostPeerId: OWNER, participants: [OWNER, 'peer_b'],
      }, OWNER);
    }
    expect(deck.retake(OWNER, 'page_3', size)?.pageRevision).toBe(2);
    expect(ids(deck)).toEqual(['page_1', 'page_2', 'page_3', 'page_4', 'page_5']);
    expect(deck.list().map((p) => p.meta.pageRevision)).toEqual([1, 1, 2, 1, 1]);
    expect(ink(deck, 3)).toEqual([]);
    expect(deck.get('page_3')!.blind.getRound()).toBeNull();
    expect(deck.get('page_3')!.blind.getSummary().correction).toBe('');
    for (const n of [1, 2, 4, 5]) expect(ink(deck, n)).toEqual([`stk_${n}`]);
    expect(deck.get('page_2')!.blind.getSummary().correction).toBe('fix 2');
    expect(deck.get('page_2')!.blind.getRound()?.roundId).toBe('rnd_2');
  });

  it('ignores ink addressed to the photo that was replaced', () => {
    const deck = fullDeck();
    const old = deck.get('page_3')!.meta;
    deck.retake(OWNER, 'page_3', size);
    const page = deck.get('page_3')!;
    expect(page.ink.applyStrokeCommit({ v: 1, type: 'stroke-commit', ...old, stroke: stroke('stk_late') })).toBe(false);
    expect(ink(deck, 3)).toEqual([]);
  });

  it('lets only the publisher change a page', () => {
    const deck = fullDeck();
    expect(deck.retake('peer_b', 'page_3', size)).toBeNull();
    expect(deck.move('peer_b', 'page_3', 1)).toBe(false);
    expect(deck.remove('peer_b', 'page_3')).toBe(false);
    deck.applyState('peer_b', [meta(3, 9)]);
    expect(deck.get('page_3')!.publisherId).toBe(OWNER);
    expect(deck.get('page_3')!.meta.pageRevision).toBe(1);
  });

  it('applies a publisher list: keeps known ink, updates one revision, ignores older ones', () => {
    const deck = fullDeck();
    const change = deck.applyState(OWNER, [meta(5), meta(1), meta(3, 2), meta(6)]);
    expect(change).toEqual({ added: ['page_6'], revised: ['page_3'], removed: ['page_2', 'page_4'] });
    expect(ids(deck)).toEqual(['page_5', 'page_1', 'page_3', 'page_6']);
    expect(ink(deck, 5)).toEqual(['stk_5']);
    expect(ink(deck, 3)).toEqual([]);
    deck.applyState(OWNER, [meta(3, 1)]);
    expect(deck.get('page_3')!.meta.pageRevision).toBe(2);
  });

  it('orders the host first and other publishers by id on every device', () => {
    const a = new StudyDeck();
    const b = new StudyDeck();
    a.add('peer_z', meta(1)); a.add('peer_a', meta(2)); a.add('peer_m', meta(3));
    b.add('peer_m', meta(3)); b.add('peer_z', meta(1)); b.add('peer_a', meta(2));
    const order = (d: StudyDeck) => d.list('peer_m').map((p) => p.publisherId);
    expect(order(a)).toEqual(['peer_m', 'peer_a', 'peer_z']);
    expect(order(b)).toEqual(order(a));
  });

  it('drops only the strokes their author undid while apart', () => {
    const deck = fullDeck();
    draw(deck, 1, 'stk_b1', 'peer_b');
    draw(deck, 1, 'stk_b2', 'peer_b');
    const page = deck.get('page_1')!;
    expect(page.ink.retainAuthorStrokes('peer_b', ['stk_b2'])).toBe(true);
    expect(ink(deck, 1)).toEqual(['stk_1', 'stk_b2']);
    expect(page.ink.retainAuthorStrokes('peer_b', ['stk_b2'])).toBe(false);
  });
});

describe('deck helpers and messages', () => {
  it('round-trips page keys and refuses malformed ones', () => {
    expect(parsePageKey(pageKey(meta(3, 12)))).toEqual({ pageId: 'page_3', pageRevision: 12 });
    for (const bad of ['page_3', 'page_3_r0', '_r1', 'a b_r1']) expect(parsePageKey(bad)).toBeNull();
  });

  it('returns the same list when a move is impossible', () => {
    const items = ['a', 'b'];
    expect(moveItem(items, 0, -1)).toBe(items);
    expect(moveItem(items, 5, 1)).toBe(items);
    expect(moveItem(items, 0, 1)).toEqual(['b', 'a']);
  });

  it('accepts valid messages and rejects oversized or malformed ones', () => {
    const base = { v: 1, roomEpoch: 'ROOM1' };
    const parse = (m: object) => parseDeckMessage(JSON.stringify({ ...base, ...m }));
    expect(parse({ type: 'deck-state', sync: true, pages: [meta(1), meta(2)] })).toMatchObject({ sync: true });
    expect(parse({ type: 'deck-state', pages: [1, 2, 3, 4, 5, 6].map((n) => meta(n)) })).toBeNull();
    expect(parse({ type: 'deck-state', pages: [meta(1), meta(1)] })).toBeNull();
    expect(parse({ type: 'deck-state', pages: [{ ...meta(1), width: -1 }] })).toBeNull();
    expect(parse({ type: 'deck-have', keys: ['page_1_r1'] })).toMatchObject({ keys: ['page_1_r1'] });
    expect(parse({ type: 'deck-have', keys: ['nope'] })).toBeNull();
    expect(parse({ type: 'deck-focus', pageId: null, openRounds: [] })).toMatchObject({ pageId: null });
    expect(parse({ type: 'live-desk', active: true, paused: false, rotation: 90 })).toMatchObject({ rotation: 90 });
    expect(parse({ type: 'live-desk', active: 'yes', paused: false, rotation: 0 })).toBeNull();
    expect(parseDeckMessage('nope')).toBeNull();
  });
});
