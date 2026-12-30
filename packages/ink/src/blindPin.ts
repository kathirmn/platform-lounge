import type { Point2D } from './coords.js';
import { INK_PROTOCOL_VERSION, type SharedPageMeta } from './protocol.js';

export type BlindPeerStatus = 'thinking' | 'ready' | 'pass' | 'disconnected';
export type BlindRoundPhase = 'collecting' | 'revealed';
export type CorrectionResolution = 'group-answer' | 'unresolved';

export interface LocalBlindPinDraft {
  readonly pin?: Point2D;
  readonly lineText?: string;
  readonly unsure?: boolean;
  readonly passed?: boolean;
  readonly lockedStatus: 'thinking' | 'ready' | 'pass';
}

export interface RevealedBlindAnswer {
  readonly peerId: string;
  readonly state: 'answered' | 'passed' | 'missing';
  readonly pin?: Point2D;
  readonly lineText?: string;
  readonly unsure?: boolean;
}

export interface PageCorrectionSummary {
  readonly correction: string;
  readonly explanation: string;
  readonly resolution: CorrectionResolution;
  readonly followUpQuestion: string;
  readonly followUpAnswer: string;
}

export const EMPTY_CORRECTION_SUMMARY: PageCorrectionSummary = {
  correction: '',
  explanation: '',
  resolution: 'group-answer',
  followUpQuestion: '',
  followUpAnswer: '',
};

export interface BlindRoundStartMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'blind-round-start';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly roundId: string;
  readonly hostPeerId: string;
  readonly participants: readonly string[];
}

export interface BlindStatusMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'blind-status';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly roundId: string;
  readonly peerId: string;
  readonly status: 'ready' | 'pass';
}

export interface BlindRevealMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'blind-reveal';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly roundId: string;
  readonly hostPeerId: string;
  readonly missingPeerIds: readonly string[];
}

export interface BlindAnswerMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'blind-answer';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly roundId: string;
  readonly peerId: string;
  readonly pin?: Point2D;
  readonly lineText?: string;
  readonly unsure?: boolean;
  readonly passed?: boolean;
}

export interface BlindRoundEndMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'blind-round-end';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly roundId: string;
  readonly hostPeerId: string;
}

export interface BlindSummaryUpdateMessage {
  readonly v: typeof INK_PROTOCOL_VERSION;
  readonly type: 'blind-summary-update';
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly summary: PageCorrectionSummary;
  /** Sent when a link reopens. Fills empty notes and never replaces newer ones. */
  readonly sync?: boolean;
}

export type BlindPinMessage =
  | BlindRoundStartMessage
  | BlindStatusMessage
  | BlindRevealMessage
  | BlindAnswerMessage
  | BlindRoundEndMessage
  | BlindSummaryUpdateMessage;

export interface BlindPinRoundState {
  readonly roundId: string;
  readonly hostPeerId: string;
  readonly roomEpoch: string;
  readonly pageId: string;
  readonly pageRevision: number;
  readonly phase: BlindRoundPhase;
  readonly participants: readonly string[];
  readonly peerStatuses: Readonly<Record<string, BlindPeerStatus>>;
  readonly revealedAnswers: Readonly<Record<string, RevealedBlindAnswer>>;
}

const ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isUnitCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

function isValidPoint(v: unknown): v is Point2D {
  return isPlainObject(v) && isUnitCoord(v.x) && isUnitCoord(v.y);
}

function clampString(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') {
    return null;
  }
  return v.slice(0, maxLen);
}

/**
 * Strictly parses and validates Phase 4C Blind Pin messages.
 * In particular, `blind-status` MUST NOT carry any guess coordinates or text fields.
 */
export function parseBlindPinMessage(raw: string): BlindPinMessage | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(obj) || obj.v !== INK_PROTOCOL_VERSION || typeof obj.type !== 'string') {
    return null;
  }
  if (
    typeof obj.roomEpoch !== 'string' ||
    !ID_RE.test(obj.roomEpoch) ||
    typeof obj.pageId !== 'string' ||
    !ID_RE.test(obj.pageId) ||
    typeof obj.pageRevision !== 'number' ||
    !Number.isInteger(obj.pageRevision) ||
    obj.pageRevision < 1
  ) {
    return null;
  }

  if (obj.type === 'blind-summary-update') {
    if (!isPlainObject(obj.summary)) {
      return null;
    }
    const correction = clampString(obj.summary.correction, 500);
    const explanation = clampString(obj.summary.explanation, 500);
    const followUpQuestion = clampString(obj.summary.followUpQuestion, 500);
    const followUpAnswer = clampString(obj.summary.followUpAnswer, 500);
    const resolution = obj.summary.resolution;
    if (
      correction === null ||
      explanation === null ||
      followUpQuestion === null ||
      followUpAnswer === null ||
      (resolution !== 'group-answer' && resolution !== 'unresolved')
    ) {
      return null;
    }
    return {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-summary-update',
      roomEpoch: obj.roomEpoch,
      pageId: obj.pageId,
      pageRevision: obj.pageRevision,
      summary: {
        correction,
        explanation,
        resolution,
        followUpQuestion,
        followUpAnswer,
      },
      ...(obj.sync === true ? { sync: true } : {}),
    };
  }

  if (typeof obj.roundId !== 'string' || !ID_RE.test(obj.roundId)) {
    return null;
  }

  switch (obj.type) {
    case 'blind-round-start': {
      if (
        typeof obj.hostPeerId !== 'string' ||
        !ID_RE.test(obj.hostPeerId) ||
        !Array.isArray(obj.participants) ||
        obj.participants.length === 0 ||
        obj.participants.length > 8
      ) {
        return null;
      }
      const participants: string[] = [];
      for (const p of obj.participants) {
        if (typeof p !== 'string' || !ID_RE.test(p)) {
          return null;
        }
        if (!participants.includes(p)) {
          participants.push(p);
        }
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-round-start',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        roundId: obj.roundId,
        hostPeerId: obj.hostPeerId,
        participants,
      };
    }

    case 'blind-status': {
      // Zero-leak guard: reject any unexpected fields (like pin, lineText, guess).
      const allowedKeys = new Set([
        'v',
        'type',
        'roomEpoch',
        'pageId',
        'pageRevision',
        'roundId',
        'peerId',
        'status',
      ]);
      for (const key of Object.keys(obj)) {
        if (!allowedKeys.has(key)) {
          return null;
        }
      }
      if (
        typeof obj.peerId !== 'string' ||
        !ID_RE.test(obj.peerId) ||
        (obj.status !== 'ready' && obj.status !== 'pass')
      ) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-status',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        roundId: obj.roundId,
        peerId: obj.peerId,
        status: obj.status,
      };
    }

    case 'blind-reveal': {
      if (typeof obj.hostPeerId !== 'string' || !ID_RE.test(obj.hostPeerId)) {
        return null;
      }
      const missingPeerIds: string[] = [];
      if (obj.missingPeerIds !== undefined) {
        if (!Array.isArray(obj.missingPeerIds) || obj.missingPeerIds.length > 8) {
          return null;
        }
        for (const id of obj.missingPeerIds) {
          if (typeof id !== 'string' || !ID_RE.test(id)) {
            return null;
          }
          missingPeerIds.push(id);
        }
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-reveal',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        roundId: obj.roundId,
        hostPeerId: obj.hostPeerId,
        missingPeerIds,
      };
    }

    case 'blind-answer': {
      if (typeof obj.peerId !== 'string' || !ID_RE.test(obj.peerId)) {
        return null;
      }
      if (obj.pin !== undefined && !isValidPoint(obj.pin)) {
        return null;
      }
      const lineText =
        obj.lineText !== undefined ? clampString(obj.lineText, 120) : undefined;
      if (lineText === null) {
        return null;
      }
      if (obj.unsure !== undefined && typeof obj.unsure !== 'boolean') {
        return null;
      }
      if (obj.passed !== undefined && typeof obj.passed !== 'boolean') {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-answer',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        roundId: obj.roundId,
        peerId: obj.peerId,
        ...(obj.pin ? { pin: obj.pin } : {}),
        ...(lineText !== undefined ? { lineText } : {}),
        ...(obj.unsure !== undefined ? { unsure: obj.unsure } : {}),
        ...(obj.passed !== undefined ? { passed: obj.passed } : {}),
      };
    }

    case 'blind-round-end': {
      if (typeof obj.hostPeerId !== 'string' || !ID_RE.test(obj.hostPeerId)) {
        return null;
      }
      return {
        v: INK_PROTOCOL_VERSION,
        type: 'blind-round-end',
        roomEpoch: obj.roomEpoch,
        pageId: obj.pageId,
        pageRevision: obj.pageRevision,
        roundId: obj.roundId,
        hostPeerId: obj.hostPeerId,
      };
    }

    default:
      return null;
  }
}

/**
 * Deterministic Phase 4C Blind Pin state store.
 *
 * Guarantees:
 * - Public ink is locked while `round.phase === 'collecting'`.
 * - Local draft guesses stay strictly in browser memory until a valid host `blind-reveal`.
 * - Non-host / stale-roundId / stale-pageRevision reveals are rejected.
 * - Late joiners cannot retrieve an earlier private round.
 * - New page revisions immediately cancel any active round and wipe stale local guesses.
 */
export class BlindPinStore {
  private activePage: SharedPageMeta | null = null;
  private round: BlindPinRoundState | null = null;
  private localDraft: LocalBlindPinDraft = { lockedStatus: 'thinking' };
  private summary: PageCorrectionSummary = { ...EMPTY_CORRECTION_SUMMARY };

  public getActivePage(): SharedPageMeta | null {
    return this.activePage;
  }

  public getRound(): BlindPinRoundState | null {
    return this.round;
  }

  public getLocalDraft(): LocalBlindPinDraft {
    return this.localDraft;
  }

  public getSummary(): PageCorrectionSummary {
    return this.summary;
  }

  public hasNotes(): boolean {
    const { correction, explanation, resolution, followUpQuestion, followUpAnswer } = this.summary;
    return (
      resolution !== EMPTY_CORRECTION_SUMMARY.resolution ||
      Boolean(correction || explanation || followUpQuestion || followUpAnswer)
    );
  }

  /** A returning student leaves a collecting round that the host has since closed. */
  public dropClosedRound(openRounds: readonly string[]): boolean {
    if (this.round?.phase !== 'collecting' || openRounds.includes(this.round.roundId)) {
      return false;
    }
    this.round = null;
    this.localDraft = { lockedStatus: 'thinking' };
    return true;
  }

  public isPublicInkLocked(): boolean {
    return this.round !== null && this.round.phase === 'collecting';
  }

  public setActivePage(next: SharedPageMeta): void {
    const unchanged =
      this.activePage !== null &&
      this.activePage.roomEpoch === next.roomEpoch &&
      this.activePage.pageId === next.pageId &&
      this.activePage.pageRevision === next.pageRevision;
    if (unchanged) {
      return;
    }
    this.activePage = next;
    // Retake / new page revision cancels any active Blind Pin round and wipes stale local guesses.
    this.round = null;
    this.localDraft = { lockedStatus: 'thinking' };
    this.summary = { ...EMPTY_CORRECTION_SUMMARY };
  }

  public clear(): void {
    this.activePage = null;
    this.round = null;
    this.localDraft = { lockedStatus: 'thinking' };
    this.summary = { ...EMPTY_CORRECTION_SUMMARY };
  }

  private matchesPage(roomEpoch: string, pageId: string, pageRevision: number): boolean {
    return (
      this.activePage !== null &&
      this.activePage.roomEpoch === roomEpoch &&
      this.activePage.pageId === pageId &&
      this.activePage.pageRevision === pageRevision
    );
  }

  /**
   * Starts a Blind Pin round. Only accepted if senderPeerId matches hostPeerId
   * and matches the active page revision.
   */
  public applyRoundStart(msg: BlindRoundStartMessage, senderPeerId: string): boolean {
    if (!this.matchesPage(msg.roomEpoch, msg.pageId, msg.pageRevision)) {
      return false;
    }
    if (senderPeerId !== msg.hostPeerId) {
      return false;
    }
    const peerStatuses: Record<string, BlindPeerStatus> = {};
    for (const pid of msg.participants) {
      peerStatuses[pid] = 'thinking';
    }
    this.round = {
      roundId: msg.roundId,
      hostPeerId: msg.hostPeerId,
      roomEpoch: msg.roomEpoch,
      pageId: msg.pageId,
      pageRevision: msg.pageRevision,
      phase: 'collecting',
      participants: [...msg.participants],
      peerStatuses,
      revealedAnswers: {},
    };
    this.localDraft = { lockedStatus: 'thinking' };
    return true;
  }

  /**
   * Updates local private draft strictly in browser memory (emits zero network messages).
   */
  public updateLocalDraft(patch: Partial<Omit<LocalBlindPinDraft, 'lockedStatus'>>): void {
    if (!this.round || this.round.phase !== 'collecting') {
      return;
    }
    this.localDraft = {
      ...this.localDraft,
      ...patch,
    };
  }

  /**
   * Locks local status as 'ready' or 'pass' and returns the zero-leak status message
   * to send over `study-ink`. Never includes coordinates or text.
   */
  public lockLocalStatus(
    localPeerId: string,
    status: 'ready' | 'pass'
  ): BlindStatusMessage | null {
    if (!this.round || this.round.phase !== 'collecting') {
      return null;
    }
    if (!this.round.participants.includes(localPeerId)) {
      return null;
    }
    this.localDraft = {
      ...this.localDraft,
      ...(status === 'pass' ? { passed: true } : { passed: false }),
      lockedStatus: status,
    };
    this.round = {
      ...this.round,
      peerStatuses: {
        ...this.round.peerStatuses,
        [localPeerId]: status,
      },
    };
    return {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-status',
      roomEpoch: this.round.roomEpoch,
      pageId: this.round.pageId,
      pageRevision: this.round.pageRevision,
      roundId: this.round.roundId,
      peerId: localPeerId,
      status,
    };
  }

  public applyPeerStatus(msg: BlindStatusMessage, senderPeerId: string): boolean {
    if (
      !this.round ||
      this.round.phase !== 'collecting' ||
      !this.matchesPage(msg.roomEpoch, msg.pageId, msg.pageRevision) ||
      msg.roundId !== this.round.roundId ||
      senderPeerId !== msg.peerId ||
      !this.round.participants.includes(msg.peerId)
    ) {
      return false;
    }
    this.round = {
      ...this.round,
      peerStatuses: {
        ...this.round.peerStatuses,
        [msg.peerId]: msg.status,
      },
    };
    return true;
  }

  public markPeerDisconnected(peerId: string): boolean {
    if (!this.round || !this.round.participants.includes(peerId)) {
      return false;
    }
    if (this.round.phase === 'collecting') {
      this.round = {
        ...this.round,
        peerStatuses: {
          ...this.round.peerStatuses,
          [peerId]: 'disconnected',
        },
      };
      return true;
    }
    if (this.round.phase === 'revealed' && !this.round.revealedAnswers[peerId]) {
      this.round = {
        ...this.round,
        revealedAnswers: {
          ...this.round.revealedAnswers,
          [peerId]: { peerId, state: 'missing' },
        },
      };
      return true;
    }
    return false;
  }

  public canRevealNormally(): boolean {
    if (!this.round || this.round.phase !== 'collecting') {
      return false;
    }
    return this.round.participants.every((pid) => {
      const st = this.round?.peerStatuses[pid];
      return st === 'ready' || st === 'pass';
    });
  }

  public getPendingOrDisconnectedPeers(): string[] {
    if (!this.round || this.round.phase !== 'collecting') {
      return [];
    }
    return this.round.participants.filter((pid) => {
      const st = this.round?.peerStatuses[pid];
      return st !== 'ready' && st !== 'pass';
    });
  }

  /**
   * Host-only reveal transition. Rejects non-host, early/forged, or stale round/revision reveals.
   */
  public applyReveal(msg: BlindRevealMessage, senderPeerId: string): boolean {
    if (
      !this.round ||
      this.round.phase !== 'collecting' ||
      !this.matchesPage(msg.roomEpoch, msg.pageId, msg.pageRevision) ||
      msg.roundId !== this.round.roundId ||
      msg.hostPeerId !== this.round.hostPeerId ||
      senderPeerId !== this.round.hostPeerId
    ) {
      return false;
    }

    const revealedAnswers: Record<string, RevealedBlindAnswer> = {};
    for (const pid of this.round.participants) {
      const st = this.round.peerStatuses[pid];
      if (st === 'disconnected' || msg.missingPeerIds.includes(pid)) {
        revealedAnswers[pid] = { peerId: pid, state: 'missing' };
      } else if (st === 'pass') {
        revealedAnswers[pid] = { peerId: pid, state: 'passed' };
      }
    }

    this.round = {
      ...this.round,
      phase: 'revealed',
      revealedAnswers,
    };
    return true;
  }

  /**
   * Builds the local `blind-answer` payload ONLY after the round has validly transitioned to `revealed`.
   * Returns `null` before reveal so local guesses can never be sent prematurely.
   */
  public buildLocalAnswerMessage(localPeerId: string): BlindAnswerMessage | null {
    if (
      !this.round ||
      this.round.phase !== 'revealed' ||
      !this.round.participants.includes(localPeerId)
    ) {
      return null;
    }
    const answerMsg: BlindAnswerMessage = {
      v: INK_PROTOCOL_VERSION,
      type: 'blind-answer',
      roomEpoch: this.round.roomEpoch,
      pageId: this.round.pageId,
      pageRevision: this.round.pageRevision,
      roundId: this.round.roundId,
      peerId: localPeerId,
      ...(this.localDraft.pin ? { pin: this.localDraft.pin } : {}),
      ...(this.localDraft.lineText?.trim()
        ? { lineText: this.localDraft.lineText.trim().slice(0, 120) }
        : {}),
      ...(this.localDraft.unsure ? { unsure: true } : {}),
      ...(this.localDraft.passed ? { passed: true } : {}),
    };
    this.applyRevealedAnswer(answerMsg, localPeerId);
    return answerMsg;
  }

  public applyRevealedAnswer(msg: BlindAnswerMessage, senderPeerId: string): boolean {
    if (
      !this.round ||
      this.round.phase !== 'revealed' ||
      !this.matchesPage(msg.roomEpoch, msg.pageId, msg.pageRevision) ||
      msg.roundId !== this.round.roundId ||
      senderPeerId !== msg.peerId ||
      !this.round.participants.includes(msg.peerId)
    ) {
      return false;
    }
    const state: RevealedBlindAnswer['state'] = msg.passed ? 'passed' : 'answered';
    this.round = {
      ...this.round,
      revealedAnswers: {
        ...this.round.revealedAnswers,
        [msg.peerId]: {
          peerId: msg.peerId,
          state,
          ...(msg.pin ? { pin: msg.pin } : {}),
          ...(msg.lineText ? { lineText: msg.lineText } : {}),
          ...(msg.unsure ? { unsure: msg.unsure } : {}),
        },
      },
    };
    return true;
  }

  public applyRoundEnd(msg: BlindRoundEndMessage, senderPeerId: string): boolean {
    if (
      !this.round ||
      !this.matchesPage(msg.roomEpoch, msg.pageId, msg.pageRevision) ||
      msg.roundId !== this.round.roundId ||
      msg.hostPeerId !== this.round.hostPeerId ||
      senderPeerId !== this.round.hostPeerId
    ) {
      return false;
    }
    this.round = null;
    this.localDraft = { lockedStatus: 'thinking' };
    return true;
  }

  public applySummaryUpdate(msg: BlindSummaryUpdateMessage): boolean {
    if (!this.matchesPage(msg.roomEpoch, msg.pageId, msg.pageRevision)) {
      return false;
    }
    if (msg.sync && this.hasNotes()) {
      return false;
    }
    this.summary = { ...msg.summary };
    return true;
  }
}
