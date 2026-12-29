import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';

export type ExportResolution = 'group-answer' | 'unresolved';

/**
 * Strict privacy-sanitized input for local PDF generation.
 * Structurally excludes participant names, room codes, invite links/secrets,
 * raw Blind Pin guesses, and private unpublished draft layers.
 */
export interface RevisionPdfInput {
  readonly imageBytes: Uint8Array;
  readonly imageMimeType: 'image/jpeg' | 'image/png';
  readonly correction: string;
  readonly explanation: string;
  readonly resolution: ExportResolution;
  readonly followUpQuestion?: string;
  readonly followUpAnswer?: string;
}

export interface RevisionPdfOutput {
  readonly bytes: Uint8Array;
  readonly pageCount: 1 | 2;
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN = 40;
const CONTENT_WIDTH = A4_WIDTH - MARGIN * 2;

/**
 * Sanitizes text for standard PDF WinAnsi encoding and strips any accidental
 * room/pair invite URLs or #fragment tokens.
 */
export function sanitizePdfText(raw: string): string {
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/\/(?:room|pair)\/[A-Z0-9]{4,12}(?:#\S+)?/gi, '[room link removed]')
    .replace(/#[A-Za-z0-9_-]{12,}/g, '[secret removed]')
    .replace(/[\r\t]+/g, ' ')
    .replace(/[^\x20-\x7E\n]/g, ' ')
    .trim();
  return cleaned;
}

function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const lines: string[] = [];
  const paragraphs = text.split('\n');
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0] ?? '';
    for (let i = 1; i < words.length; i += 1) {
      const next = `${current} ${words[i]}`;
      if (font.widthOfTextAtSize(next, fontSize) <= maxWidth) {
        current = next;
      } else {
        lines.push(current);
        current = words[i] ?? '';
      }
    }
    lines.push(current);
  }
  return lines;
}

/**
 * Generates a standards-compliant, offline-readable PDF entirely inside the browser
 * with zero external network calls.
 *
 * - Page 1: Approved composited study page + public ink, agreed correction,
 *   one-sentence explanation, and status (`Group answer` or `Unresolved`).
 * - Page 2 (only if `followUpQuestion` is non-empty): Follow-up check problem
 *   and cleanly separated answer.
 */
export async function buildLocalRevisionPdf(input: RevisionPdfInput): Promise<RevisionPdfOutput> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle('Study Revision Sheet');
  pdfDoc.setCreator('Local Offline Revision Export');
  pdfDoc.setProducer('Platform Lounge Local Exporter');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const page1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);

  // Header
  const statusLabel =
    input.resolution === 'group-answer' ? 'Status: Group answer' : 'Status: Unresolved';
  const statusColor =
    input.resolution === 'group-answer' ? rgb(0.08, 0.45, 0.25) : rgb(0.68, 0.36, 0.05);

  let cursorY = A4_HEIGHT - MARGIN;
  page1.drawText('Study Revision Sheet', {
    x: MARGIN,
    y: cursorY - 16,
    size: 16,
    font: fontBold,
    color: rgb(0.08, 0.12, 0.2),
  });

  const badgeWidth = fontBold.widthOfTextAtSize(statusLabel, 10) + 16;
  page1.drawRectangle({
    x: A4_WIDTH - MARGIN - badgeWidth,
    y: cursorY - 20,
    width: badgeWidth,
    height: 20,
    color: input.resolution === 'group-answer' ? rgb(0.92, 0.99, 0.95) : rgb(1, 0.96, 0.88),
    borderColor: statusColor,
    borderWidth: 0.75,
  });
  page1.drawText(statusLabel, {
    x: A4_WIDTH - MARGIN - badgeWidth + 8,
    y: cursorY - 13.5,
    size: 10,
    font: fontBold,
    color: statusColor,
  });

  cursorY -= 32;

  // Embedded approved page + public ink image
  const embeddedImg =
    input.imageMimeType === 'image/png'
      ? await pdfDoc.embedPng(input.imageBytes)
      : await pdfDoc.embedJpg(input.imageBytes);

  const maxImgHeight = 440;
  const scale = Math.min(CONTENT_WIDTH / embeddedImg.width, maxImgHeight / embeddedImg.height, 1);
  const drawW = embeddedImg.width * scale;
  const drawH = embeddedImg.height * scale;
  const imgX = MARGIN + (CONTENT_WIDTH - drawW) / 2;
  const imgY = cursorY - drawH;

  page1.drawRectangle({
    x: MARGIN,
    y: imgY - 4,
    width: CONTENT_WIDTH,
    height: drawH + 8,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.84, 0.88, 0.92),
    borderWidth: 0.75,
  });
  page1.drawImage(embeddedImg, {
    x: imgX,
    y: imgY,
    width: drawW,
    height: drawH,
  });

  cursorY = imgY - 24;

  // Agreed correction
  const correctionText = sanitizePdfText(input.correction) || 'No correction recorded.';
  page1.drawText('Agreed Correction', {
    x: MARGIN,
    y: cursorY,
    size: 11,
    font: fontBold,
    color: rgb(0.1, 0.16, 0.28),
  });
  cursorY -= 15;
  for (const line of wrapText(correctionText, fontRegular, 10.5, CONTENT_WIDTH).slice(0, 6)) {
    page1.drawText(line, {
      x: MARGIN,
      y: cursorY,
      size: 10.5,
      font: fontRegular,
      color: rgb(0.12, 0.14, 0.18),
    });
    cursorY -= 14;
  }

  cursorY -= 8;

  // One-sentence explanation
  const explanationText = sanitizePdfText(input.explanation) || 'No explanation recorded.';
  page1.drawText('Why (One-sentence explanation)', {
    x: MARGIN,
    y: cursorY,
    size: 11,
    font: fontBold,
    color: rgb(0.1, 0.16, 0.28),
  });
  cursorY -= 15;
  for (const line of wrapText(explanationText, fontRegular, 10.5, CONTENT_WIDTH).slice(0, 6)) {
    page1.drawText(line, {
      x: MARGIN,
      y: cursorY,
      size: 10.5,
      font: fontRegular,
      color: rgb(0.12, 0.14, 0.18),
    });
    cursorY -= 14;
  }

  // Privacy footer
  page1.drawText(
    'Generated locally offline. Excludes participant names, raw guesses, and room links.',
    {
      x: MARGIN,
      y: MARGIN - 10,
      size: 8.5,
      font: fontRegular,
      color: rgb(0.45, 0.5, 0.58),
    }
  );

  // Page 2 (only when a follow-up check problem is provided)
  const cleanQuestion = sanitizePdfText(input.followUpQuestion ?? '');
  const cleanAnswer = sanitizePdfText(input.followUpAnswer ?? '');
  let pageCount: 1 | 2 = 1;

  if (cleanQuestion.length > 0) {
    pageCount = 2;
    const page2 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
    let y2 = A4_HEIGHT - MARGIN;

    page2.drawText('Follow-up Check Problem', {
      x: MARGIN,
      y: y2 - 16,
      size: 16,
      font: fontBold,
      color: rgb(0.08, 0.12, 0.2),
    });
    y2 -= 42;

    page2.drawText('Problem', {
      x: MARGIN,
      y: y2,
      size: 12,
      font: fontBold,
      color: rgb(0.1, 0.16, 0.28),
    });
    y2 -= 18;
    for (const line of wrapText(cleanQuestion, fontRegular, 11, CONTENT_WIDTH).slice(0, 18)) {
      page2.drawText(line, {
        x: MARGIN,
        y: y2,
        size: 11,
        font: fontRegular,
        color: rgb(0.12, 0.14, 0.18),
      });
      y2 -= 16;
    }

    // Separate the check answer cleanly into the lower section of Page 2.
    const answerYStart = Math.min(y2 - 48, A4_HEIGHT * 0.42);
    page2.drawLine({
      start: { x: MARGIN, y: answerYStart + 24 },
      end: { x: A4_WIDTH - MARGIN, y: answerYStart + 24 },
      thickness: 0.75,
      color: rgb(0.8, 0.84, 0.88),
    });

    let ay = answerYStart;
    page2.drawText('Check Answer', {
      x: MARGIN,
      y: ay,
      size: 12,
      font: fontBold,
      color: rgb(0.08, 0.45, 0.25),
    });
    ay -= 18;
    const answerDisplay = cleanAnswer || 'No answer recorded.';
    for (const line of wrapText(answerDisplay, fontRegular, 11, CONTENT_WIDTH).slice(0, 14)) {
      page2.drawText(line, {
        x: MARGIN,
        y: ay,
        size: 11,
        font: fontRegular,
        color: rgb(0.12, 0.14, 0.18),
      });
      ay -= 16;
    }

    page2.drawText(
      'Generated locally offline. Excludes participant names, raw guesses, and room links.',
      {
        x: MARGIN,
        y: MARGIN - 10,
        size: 8.5,
        font: fontRegular,
        color: rgb(0.45, 0.5, 0.58),
      }
    );
  }

  const bytes = await pdfDoc.save();
  return { bytes, pageCount };
}
