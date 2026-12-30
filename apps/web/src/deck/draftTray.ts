import type { CameraRotationDegrees } from '@platform-lounge/protocol';
import { MAX_DECK_PAGES, moveItem } from '@platform-lounge/ink';

export interface PrivateDraftInput {
  readonly draftId: string;
  readonly source: 'companion-shutter' | 'companion-import' | 'single-phone-camera' | 'local-picker';
  readonly label: string;
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
}

export interface DraftEdits {
  readonly cropId: string;
  readonly rotation: CameraRotationDegrees;
  readonly inkBoost: boolean;
}

export const NO_EDITS: DraftEdits = { cropId: 'full', rotation: 0, inkBoost: false };

export interface ApprovedImage {
  readonly bytes: Uint8Array;
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly label: string;
}

/** What the next photo replaces: a draft in the tray or a page classmates already have. */
export type RetakeTarget =
  | { readonly kind: 'draft'; readonly draftId: string }
  | { readonly kind: 'page'; readonly pageId: string };

export interface IncomingDraft {
  readonly input: PrivateDraftInput;
  readonly edits: DraftEdits;
  readonly target: RetakeTarget | null;
}

export interface TrayDraft {
  /** Stays the same when the draft's photo is retaken. */
  readonly draftId: string;
  readonly input: PrivateDraftInput;
  readonly edits: DraftEdits;
  readonly approved: ApprovedImage;
  readonly replacesPageId: string | null;
}

/** Unpublished photos. They live only in the owner's memory until the owner publishes them. */
export interface DraftState {
  readonly incoming: readonly IncomingDraft[];
  readonly tray: readonly TrayDraft[];
  readonly retake: RetakeTarget | null;
  /** The tray contents the owner closed. Any later change to the tray shows it again. */
  readonly closedTray?: readonly TrayDraft[];
}

export const EMPTY_DRAFTS: DraftState = { incoming: [], tray: [], retake: null };

export function newPageCount(state: DraftState): number {
  return state.tray.filter((draft) => !draft.replacesPageId).length;
}

/** Photos wait for review in order, so a quick second shutter never overwrites the first. */
export function receiveDraft(state: DraftState, input: PrivateDraftInput): DraftState {
  if (state.incoming.length >= MAX_DECK_PAGES) return state;
  return {
    ...state,
    incoming: [...state.incoming, { input, edits: NO_EDITS, target: state.retake }],
    retake: null,
  };
}

export function dropReviewed(state: DraftState): DraftState {
  return { ...state, incoming: state.incoming.slice(1) };
}

/** Moves the photo under review into the tray, in place when it retakes another draft. */
export function acceptReviewed(
  state: DraftState,
  approved: ApprovedImage,
  edits: DraftEdits
): DraftState {
  const current = state.incoming[0];
  if (!current) return state;
  const { target, input } = current;
  const index =
    target?.kind === 'draft'
      ? state.tray.findIndex((draft) => draft.draftId === target.draftId)
      : state.tray.findIndex((draft) => target && draft.replacesPageId === target.pageId);
  const existing = state.tray[index];
  const next: TrayDraft = {
    draftId: existing?.draftId ?? input.draftId,
    input,
    edits,
    approved,
    replacesPageId:
      existing?.replacesPageId ?? (target?.kind === 'page' ? target.pageId : null),
  };
  return {
    ...dropReviewed(state),
    tray: existing
      ? state.tray.map((draft) => (draft === existing ? next : draft))
      : [...state.tray, next],
  };
}

/** Adds photos that need no review step, such as a multi-photo import. */
export function addToTray(
  state: DraftState,
  drafts: readonly Pick<TrayDraft, 'input' | 'approved'>[]
): DraftState {
  return {
    ...state,
    tray: [
      ...state.tray,
      ...drafts.map((draft) => ({
        ...draft,
        draftId: draft.input.draftId,
        edits: NO_EDITS,
        replacesPageId: null,
      })),
    ],
  };
}

/** Reopens a tray draft with its crop, rotation and Ink Boost choices. */
export function editDraft(state: DraftState, draftId: string): DraftState {
  const draft = state.tray.find((item) => item.draftId === draftId);
  if (!draft || state.incoming.some((i) => i.target?.kind === 'draft' && i.target.draftId === draftId)) {
    return state;
  }
  return {
    ...state,
    incoming: [
      { input: draft.input, edits: draft.edits, target: { kind: 'draft', draftId } },
      ...state.incoming,
    ],
  };
}

export function moveDraft(state: DraftState, draftId: string, delta: number): DraftState {
  const index = state.tray.findIndex((draft) => draft.draftId === draftId);
  return { ...state, tray: moveItem(state.tray, index, delta) };
}

export function removeDraft(state: DraftState, draftId: string): DraftState {
  const isTarget = (target: RetakeTarget | null) =>
    target?.kind === 'draft' && target.draftId === draftId;
  return {
    incoming: state.incoming.filter((item) => !isTarget(item.target)),
    tray: state.tray.filter((draft) => draft.draftId !== draftId),
    retake: isTarget(state.retake) ? null : state.retake,
  };
}

/** Unpairing on purpose discards phone photos that the owner has not reviewed yet. */
export function dropUnreviewedPhoneDrafts(state: DraftState): DraftState {
  return {
    ...state,
    incoming: state.incoming.filter(
      ({ input, target }) => !input.source.startsWith('companion-') || target?.kind === 'draft'
    ),
  };
}
