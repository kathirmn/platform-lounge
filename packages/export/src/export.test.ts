import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import {
  ExportPreviewMemoryManager,
  buildLocalDeckPdf,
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

/** The text drawn on one sheet, in drawing order. */
function sheetText(doc: PDFDocument, index: number): string {
  const contents = doc.getPage(index).node.normalizedEntries().Contents!;
  let out = '';
  for (let i = 0; i < contents.size(); i += 1) {
    const stream = contents.lookup(i);
    if (!(stream instanceof PDFRawStream)) continue;
    const ops = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
    for (const [, hex] of ops.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) {
      out += `${Buffer.from(hex!, 'hex').toString('latin1')}\n`;
    }
  }
  return out;
}

describe('multi-page deck PDF (Phase 6A)', () => {
  const page = (n: number, followUp = false) => ({
    imageBytes: TINY_PNG,
    imageMimeType: 'image/png' as const,
    correction: `Correction number ${n}`,
    explanation: `Reason number ${n}`,
    resolution: n % 2 ? ('group-answer' as const) : ('unresolved' as const),
    ...(followUp ? { followUpQuestion: `Question for ${n}`, followUpAnswer: `Answer for ${n}` } : {}),
  });

  it.each([3, 5])('puts %i approved pages in deck order', async (count) => {
    const pdf = await buildLocalDeckPdf(Array.from({ length: count }, (_, i) => page(i + 1)));
    expect(new TextDecoder('latin1').decode(pdf.bytes.slice(0, 5))).toBe('%PDF-');
    expect(pdf.pageCount).toBe(count);
    const doc = await PDFDocument.load(pdf.bytes);
    expect(doc.getPageCount()).toBe(count);
    for (let n = 1; n <= count; n += 1) {
      const text = sheetText(doc, n - 1);
      expect(text).toContain(`Page ${n} of ${count}`);
      expect(text).toContain(`Correction number ${n}`);
      expect(text).toContain(n % 2 ? 'Status: Group answer' : 'Status: Unresolved');
      expect(text).not.toContain(`Correction number ${n + 1}`);
    }
  });

  it('puts every follow-up answer on the trailing sheet, away from its question', async () => {
    const pdf = await buildLocalDeckPdf([page(1, true), page(2), page(3, true)]);
    const doc = await PDFDocument.load(pdf.bytes);
    expect(pdf.pageCount).toBe(5);
    expect(sheetText(doc, 3)).toContain('Question for 3');
    expect(sheetText(doc, 3)).not.toContain('Answer for');
    const last = sheetText(doc, 4);
    expect(last).toContain('Answer for 1');
    expect(last).toContain('Answer for 3');
  });

  it('leaves out room links, secrets and anything that is not an export field', async () => {
    const pdf = await buildLocalDeckPdf([1, 2, 3].map((n) => ({
      ...page(n),
      correction: 'See https://lounge.example/room/ABC234#secretsecretsecret1234 now',
      nickname: 'SecretNickname',
      guesses: 'RawGuessText',
    })));
    const doc = await PDFDocument.load(pdf.bytes);
    const text = [0, 1, 2].map((i) => sheetText(doc, i)).join('') + new TextDecoder('latin1').decode(pdf.bytes);
    for (const leak of ['secretsecret', '/room/', 'SecretNickname', 'RawGuessText', 'Exif']) {
      expect(text).not.toContain(leak);
    }
    expect(doc.getAuthor()).toBeUndefined();
  });

  it('refuses an empty deck', async () => {
    await expect(buildLocalDeckPdf([])).rejects.toThrow();
  });
});
