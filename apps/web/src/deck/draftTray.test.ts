import { describe, expect, it } from 'vitest';
import {
  EMPTY_DRAFTS,
  NO_EDITS,
  acceptReviewed,
  addToTray,
  dropReviewed,
  dropUnreviewedPhoneDrafts,
  editDraft,
  moveDraft,
  newPageCount,
  receiveDraft,
  removeDraft,
  type ApprovedImage,
  type DraftState,
  type PrivateDraftInput,
} from './draftTray';

const photo = (id: string, source: PrivateDraftInput['source'] = 'local-picker'): PrivateDraftInput => ({
  draftId: id, source, label: `${id}.jpg`, bytes: new Uint8Array([1]), mimeType: 'image/jpeg',
});
const approved = (label: string): ApprovedImage => ({
  bytes: new Uint8Array([2]), mimeType: 'image/jpeg', label,
});
const ids = (state: DraftState) => state.tray.map((d) => d.draftId);
const three = () =>
  addToTray(EMPTY_DRAFTS, ['a', 'b', 'c'].map((id) => ({ input: photo(id), approved: approved(id) })));

describe('private draft tray', () => {
  it('queues quick photos instead of overwriting them, up to five', () => {
    let state = EMPTY_DRAFTS;
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) state = receiveDraft(state, photo(id));
    expect(state.incoming.map((i) => i.input.draftId)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(dropReviewed(state).incoming).toHaveLength(4);
  });

  it('reorders and removes drafts before publishing', () => {
    expect(ids(moveDraft(three(), 'c', -1))).toEqual(['a', 'c', 'b']);
    expect(ids(moveDraft(three(), 'a', -1))).toEqual(['a', 'b', 'c']);
    expect(ids(removeDraft(three(), 'b'))).toEqual(['a', 'c']);
  });

  it('retakes a draft in place and keeps the others', () => {
    let state: DraftState = { ...three(), retake: { kind: 'draft', draftId: 'b' } };
    state = receiveDraft(state, photo('new'));
    expect(state.retake).toBeNull();
    state = acceptReviewed(state, approved('new'), NO_EDITS);
    expect(ids(state)).toEqual(['a', 'b', 'c']);
    expect(state.tray[1]!.approved.label).toBe('new');
    expect(state.incoming).toEqual([]);
  });

  it('reopens a draft with its own edits and keeps it when cancelled', () => {
    const edits = { cropId: 'top', rotation: 90 as const, inkBoost: true };
    let state = acceptReviewed(receiveDraft(EMPTY_DRAFTS, photo('a')), approved('a'), edits);
    state = editDraft(state, 'a');
    expect(state.incoming[0]!.edits).toEqual(edits);
    expect(editDraft(state, 'a')).toBe(state);
    expect(ids(dropReviewed(state))).toEqual(['a']);
  });

  it('a retake of a published page takes no extra slot and is kept once', () => {
    let state = three();
    for (const id of ['x', 'y']) {
      state = { ...state, retake: { kind: 'page', pageId: 'page_3' } };
      state = acceptReviewed(receiveDraft(state, photo(id)), approved(id), NO_EDITS);
    }
    expect(state.tray).toHaveLength(4);
    expect(state.tray[3]).toMatchObject({ replacesPageId: 'page_3', approved: { label: 'y' } });
    expect(newPageCount(state)).toBe(3);
  });

  it('unpairing drops unreviewed phone photos only', () => {
    let state = receiveDraft(three(), photo('p', 'companion-shutter'));
    state = receiveDraft(state, photo('q'));
    state = dropUnreviewedPhoneDrafts(state);
    expect(state.incoming.map((i) => i.input.draftId)).toEqual(['q']);
    expect(ids(state)).toEqual(['a', 'b', 'c']);
  });
});
