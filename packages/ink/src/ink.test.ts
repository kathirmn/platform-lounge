import { describe, expect, it } from 'vitest';
import {
  INK_PROTOCOL_VERSION,
  InkPageStore,
  computeContainRect,
  normalizedToSourcePixels,
  normalizedToViewport,
  parseCompanionSketchMessage,
  parseInkMessage,
  validateAndStampCompanionStroke,
  viewportToNormalized,
  type SharedPageMeta,
  type ViewportTransform,
} from './index.js';

describe('packages/ink coordinate transforms', () => {
  it('satisfies the exact 800x800 viewport / 1200x800 image fixture', () => {
    const contain = computeContainRect(800, 800, 1200, 800);
    expect(contain.x).toBeCloseTo(0, 6);
    expect(contain.width).toBeCloseTo(800, 6);
    expect(contain.height).toBeCloseTo(533.333333, 4);
    expect(contain.y).toBeCloseTo(133.333333, 4);

    const transform: ViewportTransform = {
      viewportWidth: 800,
      viewportHeight: 800,
      imageWidth: 1200,
      imageHeight: 800,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotation: 0,
    };

    const norm = viewportToNormalized(200, 400, transform);
    expect(norm).not.toBeNull();
    expect(norm!.x).toBeCloseTo(0.25, 6);
    expect(norm!.y).toBeCloseTo(0.5, 6);

    const src = normalizedToSourcePixels(norm!.x, norm!.y, 1200, 800);
    expect(src.x).toBeCloseTo(300, 6);
    expect(src.y).toBeCloseTo(400, 6);

    const back = normalizedToViewport(norm!.x, norm!.y, transform);
    expect(back.x).toBeCloseTo(200, 6);
    expect(back.y).toBeCloseTo(400, 6);
  });

  it('ignores pointer taps in the letterbox margin outside the image rectangle', () => {
    const transform: ViewportTransform = {
      viewportWidth: 800,
      viewportHeight: 800,
      imageWidth: 1200,
      imageHeight: 800,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotation: 0,
    };

    // Top letterbox is y in [0, 133.33), bottom letterbox is y in (666.67, 800].
    expect(viewportToNormalized(400, 40, transform)).toBeNull();
    expect(viewportToNormalized(400, 750, transform)).toBeNull();
  });

  it('round-trips accurately under independent zoom, pan, and rotation (0/90/180/270)', () => {
    const rotations = [0, 90, 180, 270] as const;
    for (const rotation of rotations) {
      const transform: ViewportTransform = {
        viewportWidth: 640,
        viewportHeight: 480,
        imageWidth: 1200,
        imageHeight: 800,
        zoom: 2.25,
        panX: -45,
        panY: 30,
        rotation,
      };
      const target = { x: 0.37, y: 0.62 };
      const vp = normalizedToViewport(target.x, target.y, transform);
      const roundTripped = viewportToNormalized(vp.x, vp.y, transform);
      expect(roundTripped).not.toBeNull();
      expect(roundTripped!.x).toBeCloseTo(target.x, 5);
      expect(roundTripped!.y).toBeCloseTo(target.y, 5);
    }
  });
});

describe('packages/ink protocol, store, and companion relay stamping', () => {
  const pageRev1: SharedPageMeta = {
    roomEpoch: 'ROOM42',
    pageId: 'page_1',
    pageRevision: 1,
    width: 1200,
    height: 800,
    orientation: 0,
  };

  it('deduplicates strokeId, ignores stale pageRevision/roomEpoch, and handles undo', () => {
    const store = new InkPageStore();
    store.setActivePage(pageRev1);

    const validStroke = {
      v: INK_PROTOCOL_VERSION,
      type: 'stroke-commit' as const,
      roomEpoch: 'ROOM42',
      pageId: 'page_1',
      pageRevision: 1,
      stroke: {
        strokeId: 'stk_001',
        authorPeerId: 'peer_owner',
        tool: 'pen' as const,
        color: '#1d4ed8',
        widthNorm: 0.006,
        createdAt: 1_700_000_000_000,
        points: [
          { x: 0.25, y: 0.5 },
          { x: 0.3, y: 0.55 },
        ],
      },
    };

    expect(store.applyStrokeCommit(validStroke)).toBe(true);
    // Duplicate strokeId must be ignored.
    expect(store.applyStrokeCommit(validStroke)).toBe(false);
    expect(store.getStrokes()).toHaveLength(1);

    // Wrong revision and wrong roomEpoch must be ignored.
    expect(
      store.applyStrokeCommit({
        ...validStroke,
        pageRevision: 2,
        stroke: { ...validStroke.stroke, strokeId: 'stk_002' },
      })
    ).toBe(false);
    expect(
      store.applyStrokeCommit({
        ...validStroke,
        roomEpoch: 'OTHER',
        stroke: { ...validStroke.stroke, strokeId: 'stk_003' },
      })
    ).toBe(false);
    expect(store.getStrokes()).toHaveLength(1);

    // Undo removes the stroke cleanly for its author.
    expect(
      store.applyStrokeUndo({
        v: INK_PROTOCOL_VERSION,
        type: 'stroke-undo',
        roomEpoch: 'ROOM42',
        pageId: 'page_1',
        pageRevision: 1,
        strokeId: 'stk_001',
        authorPeerId: 'peer_owner',
      })
    ).toBe(true);
    expect(store.getStrokes()).toHaveLength(0);

    // New page revision clears state and rejects old revision strokes.
    store.setActivePage({ ...pageRev1, pageId: 'page_2', pageRevision: 2 });
    expect(store.applyStrokeCommit(validStroke)).toBe(false);
  });

  it('validates and re-stamps companion strokes strictly under ownerPeerId and rejects stale pairGen', () => {
    const rawMsg = JSON.stringify({
      v: 1,
      type: 'companion-stroke-commit',
      pairGen: 3,
      roomEpoch: 'ROOM42',
      pageId: 'page_1',
      pageRevision: 1,
      stroke: {
        strokeId: 'stk_phone_1',
        tool: 'highlighter',
        color: '#dc2626',
        widthNorm: 0.024,
        createdAt: 1_700_000_000_000,
        points: [{ x: 0.4, y: 0.4 }],
      },
    });

    const parsed = parseCompanionSketchMessage(rawMsg);
    expect(parsed?.type).toBe('companion-stroke-commit');
    if (parsed?.type !== 'companion-stroke-commit') {
      throw new Error('Expected companion-stroke-commit');
    }

    // Stale pairGen rejected.
    expect(validateAndStampCompanionStroke(parsed, 4, 'peer_owner_real', pageRev1)).toBeNull();

    // Valid pairGen stamped strictly under ownerPeerId.
    const stamped = validateAndStampCompanionStroke(parsed, 3, 'peer_owner_real', pageRev1);
    expect(stamped).not.toBeNull();
    expect(stamped!.stroke.authorPeerId).toBe('peer_owner_real');
    expect(parseInkMessage(JSON.stringify(stamped))).not.toBeNull();
  });
});
