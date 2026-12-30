import type {
  InkStroke,
  PointerClearMessage,
  PointerMoveMessage,
  SharedPageMeta,
  StrokeCommitMessage,
  StrokeUndoMessage,
} from './protocol.js';

export interface RemotePointerState {
  readonly peerId: string;
  readonly nickname: string;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  readonly updatedAt: number;
}

/**
 * Deterministic ink state store bound to `{ roomEpoch, pageId, pageRevision }`.
 *
 * - Deduplicates `strokeId`s
 * - Ignores stale strokes, undos, or pointers targeting older revisions or mismatched epochs
 * - Resets cleanly on retake / new page revision
 */
export class InkPageStore {
  private activePage: SharedPageMeta | null = null;
  private strokes: InkStroke[] = [];
  private readonly seenStrokeIds = new Set<string>();
  private readonly pointers = new Map<string, RemotePointerState>();

  public getActivePage(): SharedPageMeta | null {
    return this.activePage;
  }

  public getStrokes(): readonly InkStroke[] {
    return this.strokes;
  }

  public getRemotePointers(): readonly RemotePointerState[] {
    return Array.from(this.pointers.values());
  }

  /**
   * Switches to a new shared page or newer pageRevision, clearing stale ink cleanly.
   * Ignores regressive/older revisions for the same pageId.
   */
  public setActivePage(next: SharedPageMeta): boolean {
    if (
      this.activePage &&
      this.activePage.roomEpoch === next.roomEpoch &&
      this.activePage.pageId === next.pageId &&
      next.pageRevision <= this.activePage.pageRevision
    ) {
      return false;
    }
    this.activePage = next;
    this.strokes = [];
    this.seenStrokeIds.clear();
    this.pointers.clear();
    return true;
  }

  public replaceSyncedState(page: SharedPageMeta, strokes: readonly InkStroke[]): void {
    this.activePage = page;
    this.strokes = [];
    this.seenStrokeIds.clear();
    this.pointers.clear();
    for (const stroke of strokes) {
      if (!this.seenStrokeIds.has(stroke.strokeId)) {
        this.seenStrokeIds.add(stroke.strokeId);
        this.strokes.push(stroke);
      }
    }
  }

  public clear(): void {
    this.activePage = null;
    this.strokes = [];
    this.seenStrokeIds.clear();
    this.pointers.clear();
  }

  private matchesActive(roomEpoch: string, pageId: string, pageRevision: number): boolean {
    return (
      this.activePage !== null &&
      this.activePage.roomEpoch === roomEpoch &&
      this.activePage.pageId === pageId &&
      this.activePage.pageRevision === pageRevision
    );
  }

  public applyStrokeCommit(msg: StrokeCommitMessage): boolean {
    if (!this.matchesActive(msg.roomEpoch, msg.pageId, msg.pageRevision)) {
      return false;
    }
    if (this.seenStrokeIds.has(msg.stroke.strokeId)) {
      return false;
    }
    this.seenStrokeIds.add(msg.stroke.strokeId);
    this.strokes = [...this.strokes, msg.stroke];
    return true;
  }

  public applyStrokeUndo(msg: StrokeUndoMessage): boolean {
    if (!this.matchesActive(msg.roomEpoch, msg.pageId, msg.pageRevision)) {
      return false;
    }
    const idx = this.strokes.findIndex(
      (s) => s.strokeId === msg.strokeId && s.authorPeerId === msg.authorPeerId
    );
    if (idx === -1) {
      return false;
    }
    this.strokes = [...this.strokes.slice(0, idx), ...this.strokes.slice(idx + 1)];
    return true;
  }

  /** Drops an author's strokes that they no longer have, such as undos made while apart. */
  public retainAuthorStrokes(authorPeerId: string, strokeIds: readonly string[]): boolean {
    const keep = new Set(strokeIds);
    const next = this.strokes.filter((s) => s.authorPeerId !== authorPeerId || keep.has(s.strokeId));
    if (next.length === this.strokes.length) return false;
    this.strokes = next;
    return true;
  }

  public findLatestStrokeIdByAuthor(authorPeerId: string): string | null {
    for (let i = this.strokes.length - 1; i >= 0; i -= 1) {
      const candidate = this.strokes[i];
      if (candidate && candidate.authorPeerId === authorPeerId) {
        return candidate.strokeId;
      }
    }
    return null;
  }

  public applyPointerMove(msg: PointerMoveMessage, now = Date.now()): boolean {
    if (!this.matchesActive(msg.roomEpoch, msg.pageId, msg.pageRevision)) {
      return false;
    }
    this.pointers.set(msg.peerId, {
      peerId: msg.peerId,
      nickname: msg.nickname,
      x: msg.x,
      y: msg.y,
      color: msg.color,
      updatedAt: now,
    });
    return true;
  }

  public applyPointerClear(msg: PointerClearMessage): boolean {
    if (!this.matchesActive(msg.roomEpoch, msg.pageId, msg.pageRevision)) {
      return false;
    }
    return this.pointers.delete(msg.peerId);
  }

  public pruneExpiredPointers(now = Date.now(), ttlMs = 1800): boolean {
    let removed = false;
    for (const [peerId, ptr] of this.pointers.entries()) {
      if (now - ptr.updatedAt > ttlMs) {
        this.pointers.delete(peerId);
        removed = true;
      }
    }
    return removed;
  }
}
