import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
  type RGB,
} from 'pdf-lib';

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
  readonly pageCount: number;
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

const INK = rgb(0.12, 0.14, 0.18);
const HEADING = rgb(0.1, 0.16, 0.28);
const PRIVACY_FOOTER =
  'Generated locally offline. Excludes participant names, raw guesses, and room links.';

interface PdfFonts {
  readonly regular: PDFFont;
  readonly bold: PDFFont;
}

/** One approved page in deck order. */
export async function buildLocalRevisionPdf(input: RevisionPdfInput): Promise<RevisionPdfOutput> {
  return buildLocalDeckPdf([input]);
}

/**
 * Builds one offline PDF inside the browser with zero network calls.
 *
 * - One sheet per approved page, in deck order: the page with its public ink, agreed
 *   correction, one-sentence explanation and status.
 * - Optional follow-up problems after the pages. A single page keeps its problem and answer on
 *   one sheet. A deck lists every problem first and puts all answers on the trailing sheet.
 */
export async function buildLocalDeckPdf(
  pages: readonly RevisionPdfInput[]
): Promise<RevisionPdfOutput> {
  if (pages.length === 0) {
    throw new Error('There are no approved pages to export.');
  }
  const doc = await PDFDocument.create();
  doc.setTitle('Study Revision Sheet');
  doc.setCreator('Local Offline Revision Export');
  doc.setProducer('Platform Lounge Local Exporter');
  const fonts: PdfFonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };

  for (const [index, page] of pages.entries()) {
    await drawStudyPage(
      doc,
      fonts,
      page,
      pages.length > 1 ? `Study Revision Sheet - Page ${index + 1} of ${pages.length}` : 'Study Revision Sheet'
    );
  }

  const followUps = pages.flatMap((page, index) => {
    const question = sanitizePdfText(page.followUpQuestion ?? '');
    const answer = sanitizePdfText(page.followUpAnswer ?? '') || 'No answer recorded.';
    return question ? [{ label: `Page ${index + 1}`, question, answer }] : [];
  });
  if (followUps.length > 0 && pages.length === 1) {
    drawSingleFollowUp(doc, fonts, followUps[0]!);
  } else if (followUps.length > 0) {
    drawList(doc, fonts, 'Follow-up Check Problems', followUps.map((f) => [f.label, f.question]));
    drawList(doc, fonts, 'Check Answers', followUps.map((f) => [f.label, f.answer]));
  }

  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount() };
}

function addSheet(doc: PDFDocument, fonts: PdfFonts, title: string): PDFPage {
  const sheet = doc.addPage([A4_WIDTH, A4_HEIGHT]);
  sheet.drawText(title, {
    x: MARGIN,
    y: A4_HEIGHT - MARGIN - 16,
    size: 16,
    font: fonts.bold,
    color: rgb(0.08, 0.12, 0.2),
  });
  sheet.drawText(PRIVACY_FOOTER, {
    x: MARGIN,
    y: MARGIN - 10,
    size: 8.5,
    font: fonts.regular,
    color: rgb(0.45, 0.5, 0.58),
  });
  return sheet;
}

/** Draws a heading and wrapped body. Returns the y position below them. */
function drawBlock(
  sheet: PDFPage,
  fonts: PdfFonts,
  y: number,
  heading: string,
  body: string,
  style: { size: number; headingSize: number; maxLines: number; color?: RGB }
): number {
  const lineHeight = style.size + (style.size > 10.5 ? 5 : 3.5);
  sheet.drawText(heading, {
    x: MARGIN,
    y,
    size: style.headingSize,
    font: fonts.bold,
    color: style.color ?? HEADING,
  });
  let cursor = y - lineHeight - 1;
  for (const line of wrapText(body, fonts.regular, style.size, CONTENT_WIDTH).slice(0, style.maxLines)) {
    sheet.drawText(line, { x: MARGIN, y: cursor, size: style.size, font: fonts.regular, color: INK });
    cursor -= lineHeight;
  }
  return cursor;
}

async function drawStudyPage(
  doc: PDFDocument,
  fonts: PdfFonts,
  input: RevisionPdfInput,
  title: string
): Promise<void> {
  const sheet = addSheet(doc, fonts, title);
  const agreed = input.resolution === 'group-answer';
  const statusLabel = agreed ? 'Status: Group answer' : 'Status: Unresolved';
  const statusColor = agreed ? rgb(0.08, 0.45, 0.25) : rgb(0.68, 0.36, 0.05);
  const badgeWidth = fonts.bold.widthOfTextAtSize(statusLabel, 10) + 16;
  const top = A4_HEIGHT - MARGIN;
  sheet.drawRectangle({
    x: A4_WIDTH - MARGIN - badgeWidth,
    y: top - 20,
    width: badgeWidth,
    height: 20,
    color: agreed ? rgb(0.92, 0.99, 0.95) : rgb(1, 0.96, 0.88),
    borderColor: statusColor,
    borderWidth: 0.75,
  });
  sheet.drawText(statusLabel, {
    x: A4_WIDTH - MARGIN - badgeWidth + 8,
    y: top - 13.5,
    size: 10,
    font: fonts.bold,
    color: statusColor,
  });

  const image =
    input.imageMimeType === 'image/png'
      ? await doc.embedPng(input.imageBytes)
      : await doc.embedJpg(input.imageBytes);
  const scale = Math.min(CONTENT_WIDTH / image.width, 440 / image.height, 1);
  const width = image.width * scale;
  const height = image.height * scale;
  const imageY = top - 32 - height;
  sheet.drawRectangle({
    x: MARGIN,
    y: imageY - 4,
    width: CONTENT_WIDTH,
    height: height + 8,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.84, 0.88, 0.92),
    borderWidth: 0.75,
  });
  sheet.drawImage(image, { x: MARGIN + (CONTENT_WIDTH - width) / 2, y: imageY, width, height });

  const style = { size: 10.5, headingSize: 11, maxLines: 6 };
  const y = drawBlock(
    sheet,
    fonts,
    imageY - 24,
    'Agreed Correction',
    sanitizePdfText(input.correction) || 'No correction recorded.',
    style
  );
  drawBlock(
    sheet,
    fonts,
    y - 8,
    'Why (One-sentence explanation)',
    sanitizePdfText(input.explanation) || 'No explanation recorded.',
    style
  );
}

function drawSingleFollowUp(
  doc: PDFDocument,
  fonts: PdfFonts,
  followUp: { question: string; answer: string }
): void {
  const sheet = addSheet(doc, fonts, 'Follow-up Check Problem');
  const y = drawBlock(sheet, fonts, A4_HEIGHT - MARGIN - 42, 'Problem', followUp.question, {
    size: 11,
    headingSize: 12,
    maxLines: 18,
  });
  // Keep the answer well below the problem.
  const answerY = Math.min(y - 48, A4_HEIGHT * 0.42);
  sheet.drawLine({
    start: { x: MARGIN, y: answerY + 24 },
    end: { x: A4_WIDTH - MARGIN, y: answerY + 24 },
    thickness: 0.75,
    color: rgb(0.8, 0.84, 0.88),
  });
  drawBlock(sheet, fonts, answerY, 'Check Answer', followUp.answer, {
    size: 11,
    headingSize: 12,
    maxLines: 14,
    color: rgb(0.08, 0.45, 0.25),
  });
}

function drawList(
  doc: PDFDocument,
  fonts: PdfFonts,
  title: string,
  items: readonly (readonly [string, string])[]
): void {
  const style = { size: 10.5, headingSize: 11, maxLines: 14 };
  let sheet = addSheet(doc, fonts, title);
  let y = A4_HEIGHT - MARGIN - 42;
  for (const [heading, body] of items) {
    const lines = Math.min(style.maxLines, wrapText(body, fonts.regular, style.size, CONTENT_WIDTH).length);
    if (y - 15 - lines * 14 < MARGIN + 10) {
      sheet = addSheet(doc, fonts, `${title} (continued)`);
      y = A4_HEIGHT - MARGIN - 42;
    }
    y = drawBlock(sheet, fonts, y, heading, body, style) - 10;
  }
}
