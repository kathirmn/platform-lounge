import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  ExportPreviewMemoryManager,
  buildLocalRevisionPdf,
  sanitizePdfText,
} from './index.js';

// Valid 1x1 PNG binary
const TINY_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
  0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0, 0, 3, 1, 1,
  0, 24, 221, 141, 176, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

describe('packages/export local offline PDF exporter (Phase 4D)', () => {
  it('generates a valid 1-page %PDF- without follow-up and 2-page %PDF- with follow-up', async () => {
    const onePage = await buildLocalRevisionPdf({
      imageBytes: TINY_PNG,
      imageMimeType: 'image/png',
      correction: 'Flip the minus sign in step 2.',
      explanation: 'Distributing -1 across (x - 4) gives -x + 4.',
      resolution: 'group-answer',
    });

    const header1 = new TextDecoder('latin1').decode(onePage.bytes.slice(0, 5));
    expect(header1).toBe('%PDF-');
    expect(onePage.pageCount).toBe(1);
    const parsed1 = await PDFDocument.load(onePage.bytes);
    expect(parsed1.getPageCount()).toBe(1);

    const twoPage = await buildLocalRevisionPdf({
      imageBytes: TINY_PNG,
      imageMimeType: 'image/png',
      correction: 'Flip the minus sign in step 2.',
      explanation: 'Distributing -1 across (x - 4) gives -x + 4.',
      resolution: 'unresolved',
      followUpQuestion: 'Try distributing -2(y - 3).',
      followUpAnswer: '-2y + 6',
    });

    const header2 = new TextDecoder('latin1').decode(twoPage.bytes.slice(0, 5));
    expect(header2).toBe('%PDF-');
    expect(twoPage.pageCount).toBe(2);
    const parsed2 = await PDFDocument.load(twoPage.bytes);
    expect(parsed2.getPageCount()).toBe(2);
  });

  it('strips accidental room links/secrets and excludes forbidden metadata from PDF output', async () => {
    const sanitized = sanitizePdfText(
      'See https://platform-lounge.example/room/AB12CD#superSecretToken9999 and /pair/XY98ZT#pairSecret123456'
    );
    expect(sanitized).not.toContain('AB12CD');
    expect(sanitized).not.toContain('superSecretToken9999');
    expect(sanitized).not.toContain('pairSecret123456');

    const result = await buildLocalRevisionPdf({
      imageBytes: TINY_PNG,
      imageMimeType: 'image/png',
      correction: 'Correct factor is (x + 2). https://example.com/room/SECRET99#secretFragment12345',
      explanation: 'Checking roots confirms x = -2.',
      resolution: 'group-answer',
    });

    const rawText = new TextDecoder('latin1').decode(result.bytes);
    expect(rawText).not.toContain('SECRET99');
    expect(rawText).not.toContain('secretFragment12345');
    expect(rawText).not.toContain('Alice');
    expect(rawText).not.toContain('Line 3 raw guess');
  });

  it('deterministically revokes all Object URLs via ExportPreviewMemoryManager', () => {
    const created: string[] = [];
    const revoked: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => {
        const u = `blob:test-${created.length + 1}`;
        created.push(u);
        return u;
      }),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn((u: string) => {
        revoked.push(u);
      }),
    });

    try {
      const mgr = new ExportPreviewMemoryManager();
      const u1 = mgr.createObjectUrl(new Blob(['a']));
      const u2 = mgr.createObjectUrl(new Blob(['b']));
      expect(mgr.activeCount()).toBe(2);
      mgr.revoke(u1);
      expect(mgr.activeCount()).toBe(1);
      mgr.revokeAll();
      expect(mgr.activeCount()).toBe(0);
      expect(revoked).toEqual([u1, u2]);
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: origRevoke });
    }
  });
});
