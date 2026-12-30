import { BlindPinStore } from './blindPin.js';
import type { DisplayRotation } from './coords.js';
import { INK_PROTOCOL_VERSION, type SharedPageMeta } from './protocol.js';
import { InkPageStore } from './store.js';

export const MAX_DECK_PAGES = 5;
export const MAX_SYNC_STROKE_IDS = 5000;

const ID_RE = /^[A-Za-z0-9_-]{3,48}$/;
const KEY_RE = /^([A-Za-z0-9_-]{3,48})_r([1-9]\d{0,5})$/;

/** Names one exact version of one page. Transfers and receipts use it, never the bare page id. */
export function pageKey(page: { readonly pageId: string; readonly pageRevision: number }): string {
  return `${page.pageId}_r${page.pageRevision}`;
}

export function parsePageKey(key: string): { pageId: string; pageRevision: number } | null {
  const match = KEY_RE.exec(key);
  return match ? { pageId: match[1]!, pageRevision: Number(match[2]) } : null;
}

/** Moves one item by `delta` places. Returns the same array when the move is impossible. */
export function moveItem<T>(items: readonly T[], index: number, delta: number): readonly T[] {
  const target = index + delta;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

type PageSize = Pick<SharedPageMeta, 'width' | 'height' | 'orientation'>;

export interface DeckPage {
  readonly publisherId: string;
  readonly meta: SharedPageMeta;
  /** Each page owns its ink and its Blind Pin and correction state. */
  readonly ink: InkPageStore;
  readonly blind: BlindPinStore;
}

export interface DeckChange {
  readonly added: readonly string[];
  readonly revised: readonly string[];
  readonly removed: readonly string[];
}

/**
 * The room's approved pages. Every student may publish, but only a page's publisher can
 * replace, move or remove it. Changing one page never touches another page's ink.
 */
export class StudyDeck {
  private readonly decks = new Map<string, DeckPage[]>();

  /** Deck order is the same for everyone: the host's pages, then other publishers by id. */
  public list(hostId?: string | null): DeckPage[] {
    return [...this.decks.keys()]
      .sort((a, b) => Number(b === hostId) - Number(a === hostId) || (a < b ? -1 : 1))
      .flatMap((id) => this.decks.get(id)!);
  }

  public ownPages(publisherId: string): readonly DeckPage[] {
    return this.decks.get(publisherId) ?? [];
  }

  public get(pageId: string): DeckPage | null {
    for (const pages of this.decks.values()) {
      const page = pages.find((p) => p.meta.pageId === pageId);
      if (page) return page;
    }
    return null;
  }

  public add(publisherId: string, meta: SharedPageMeta): boolean {
    const pages = this.decks.get(publisherId) ?? [];
    if (pages.length >= MAX_DECK_PAGES || this.get(meta.pageId)) return false;
    this.decks.set(publisherId, [...pages, createPage(publisherId, meta)]);
    return true;
  }

  /** Replaces one page's photo: next revision, clean ink and Blind Pin state, same position. */
  public retake(publisherId: string, pageId: string, size: PageSize): SharedPageMeta | null {
    const page = this.ownPages(publisherId).find((p) => p.meta.pageId === pageId);
    if (!page) return null;
    const meta = { ...page.meta, ...size, pageRevision: page.meta.pageRevision + 1 };
    this.replace(page, meta);
    return meta;
  }

  public move(publisherId: string, pageId: string, delta: number): boolean {
    const pages = this.ownPages(publisherId);
    const next = moveItem(pages, pages.findIndex((p) => p.meta.pageId === pageId), delta);
    if (next === pages) return false;
    this.decks.set(publisherId, [...next]);
    return true;
  }

  public remove(publisherId: string, pageId: string): boolean {
    const pages = this.ownPages(publisherId);
    const next = pages.filter((p) => p.meta.pageId !== pageId);
    if (next.length === pages.length) return false;
    this.setPages(publisherId, next);
    return true;
  }

  /** Applies a publisher's own list. Older revisions and other publishers' pages are ignored. */
  public applyState(publisherId: string, metas: readonly SharedPageMeta[]): DeckChange {
    const added: string[] = [];
    const revised: string[] = [];
    const before = this.ownPages(publisherId);
    const next: DeckPage[] = [];
    for (const meta of metas.slice(0, MAX_DECK_PAGES)) {
      const known = this.get(meta.pageId);
      if (known && known.publisherId !== publisherId) continue;
      if (!known) {
        added.push(meta.pageId);
        next.push(createPage(publisherId, meta));
      } else if (meta.pageRevision > known.meta.pageRevision) {
        revised.push(meta.pageId);
        next.push(this.replace(known, meta));
      } else {
        next.push(known);
      }
    }
    this.setPages(publisherId, next);
    const removed = before
      .map((p) => p.meta.pageId)
      .filter((id) => !next.some((p) => p.meta.pageId === id));
    return { added, revised, removed };
  }

  public clear(): void {
    this.decks.clear();
  }

  private setPages(publisherId: string, pages: DeckPage[]): void {
    if (pages.length > 0) this.decks.set(publisherId, pages);
    else this.decks.delete(publisherId);
  }

  private replace(page: DeckPage, meta: SharedPageMeta): DeckPage {
    const next = createPage(page.publisherId, meta);
    this.decks.set(
      page.publisherId,
      this.ownPages(page.publisherId).map((p) => (p === page ? next : p))
    );
    return next;
  }
}

function createPage(publisherId: string, meta: SharedPageMeta): DeckPage {
  const ink = new InkPageStore();
  const blind = new BlindPinStore();
  ink.setActivePage(meta);
  blind.setActivePage(meta);
  return { publisherId, meta, ink, blind };
}

interface DeckEnvelope {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly roomEpoch: string;
}

/** A publisher's complete own list. `sync` asks the receiver which pages it already holds. */
export interface DeckStateMessage extends DeckEnvelope {
  readonly type: 'deck-state';
  readonly sync: boolean;
  readonly pages: readonly SharedPageMeta[];
}

/** A receiver's verified pages, so the publisher sends only what is missing. */
export interface DeckHaveMessage extends DeckEnvelope {
  readonly type: 'deck-have';
  readonly keys: readonly string[];
}

/** The page the host is on. Classmates may jump there, but are never moved. */
export interface DeckFocusMessage extends DeckEnvelope {
  readonly type: 'deck-focus';
  readonly pageId: string | null;
  /** Blind Pin rounds still collecting. A returning student drops any other open round. */
  readonly openRounds: readonly string[];
}

/** The sender's own current strokes on a page, so undos made while apart also apply. */
export interface StrokeSyncMessage extends DeckEnvelope {
  readonly type: 'stroke-sync';
  readonly pageId: string;
  readonly pageRevision: number;
  readonly strokeIds: readonly string[];
}

export interface LiveDeskMessage extends DeckEnvelope {
  readonly type: 'live-desk';
  readonly active: boolean;
  /** Video to this receiver was paused to protect voice on a weak link. */
  readonly paused: boolean;
  readonly rotation: DisplayRotation;
}

export type DeckMessage =
  | DeckStateMessage
  | DeckHaveMessage
  | DeckFocusMessage
  | StrokeSyncMessage
  | LiveDeskMessage;

const ROTATIONS = new Set<unknown>([0, 90, 180, 270]);
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
const isRevision = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 1 && v < 1_000_000;
const isSize = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 20_000;

function isIdList(v: unknown, max: number): v is string[] {
  return Array.isArray(v) && v.length <= max && v.every(isId);
}

export function parseDeckMessage(raw: string): DeckMessage | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(obj) || obj.v !== INK_PROTOCOL_VERSION || !isId(obj.roomEpoch)) return null;
  const base = { v: INK_PROTOCOL_VERSION, roomEpoch: obj.roomEpoch } as const;

  switch (obj.type) {
    case 'deck-state': {
      if (!Array.isArray(obj.pages) || obj.pages.length > MAX_DECK_PAGES) return null;
      const pages: SharedPageMeta[] = [];
      for (const p of obj.pages as unknown[]) {
        if (
          !isObject(p) || !isId(p.pageId) || !isRevision(p.pageRevision) ||
          !isSize(p.width) || !isSize(p.height) || !ROTATIONS.has(p.orientation) ||
          pages.some((other) => other.pageId === p.pageId)
        ) return null;
        pages.push({
          roomEpoch: base.roomEpoch,
          pageId: p.pageId,
          pageRevision: p.pageRevision,
          width: p.width,
          height: p.height,
          orientation: p.orientation as DisplayRotation,
        });
      }
      return { ...base, type: 'deck-state', sync: obj.sync === true, pages };
    }
    case 'deck-have':
      if (
        !Array.isArray(obj.keys) || obj.keys.length > MAX_DECK_PAGES ||
        !obj.keys.every((key) => typeof key === 'string' && KEY_RE.test(key))
      ) return null;
      return { ...base, type: 'deck-have', keys: obj.keys as string[] };
    case 'deck-focus':
      if ((obj.pageId !== null && !isId(obj.pageId)) || !isIdList(obj.openRounds, 20)) return null;
      return { ...base, type: 'deck-focus', pageId: obj.pageId, openRounds: obj.openRounds };
    case 'stroke-sync':
      if (
        !isId(obj.pageId) || !isRevision(obj.pageRevision) ||
        !isIdList(obj.strokeIds, MAX_SYNC_STROKE_IDS)
      ) return null;
      return {
        ...base,
        type: 'stroke-sync',
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        strokeIds: obj.strokeIds,
      };
    case 'live-desk':
      if (
        typeof obj.active !== 'boolean' || typeof obj.paused !== 'boolean' ||
        !ROTATIONS.has(obj.rotation)
      ) return null;
      return {
        ...base,
        type: 'live-desk',
        active: obj.active,
        paused: obj.paused,
        rotation: obj.rotation as DisplayRotation,
      };
    default:
      return null;
  }
}
