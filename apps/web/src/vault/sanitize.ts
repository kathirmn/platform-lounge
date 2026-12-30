import type { DeckPageView } from '../room/useStudyRoomRtc';
import type { VaultDeckRecord, VaultPageRecord, VaultStroke } from './types';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips URLs, room/pair invite paths, URL #fragments, TURN URIs, and any
 * explicit forbidden session strings (room codes, nicknames, secrets).
 */
export function sanitizeVaultText(
  raw: string,
  forbiddenTokens: readonly string[] = []
): string {
  let out = raw
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/turns?:\S+/gi, '[relay removed]')
    .replace(/\/(?:room|pair)\/[A-Z0-9]{4,12}(?:#\S+)?/gi, '[room link removed]')
    .replace(/#[A-Za-z0-9_-]{12,}/g, '[secret removed]');

  for (const token of forbiddenTokens) {
    const trimmed = token.trim();
    if (trimmed.length >= 2) {
      out = out.replace(new RegExp(escapeRegExp(trimmed), 'gi'), '[removed]');
    }
  }

  return out.replace(/[\r\t]+/g, ' ').trim().slice(0, 500);
}

function makeVaultId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return `vault_${Date.now()}_${hex}`;
}

export interface BuildVaultDeckInput {
  readonly title?: string;
  readonly pages: readonly DeckPageView[];
  /** Ephemeral room/session identifiers that MUST NEVER be stored in IndexedDB. */
  readonly forbiddenTokens?: readonly string[];
}

/**
 * Converts approved Study Deck pages into a strictly sanitized offline vault record.
 * Excludes participant names, room codes, invite links/secrets, TURN credentials,
 * raw Blind Pin guesses, unpublished drafts, and chat messages.
 */
export function buildSanitizedVaultDeck(input: BuildVaultDeckInput): VaultDeckRecord | null {
  const forbidden = input.forbiddenTokens ?? [];
  const readyPages = input.pages.filter((page) => page.image !== null);
  if (readyPages.length === 0) {
    return null;
  }

  let approxBytes = 0;
  const pages: VaultPageRecord[] = readyPages.map((page, index) => {
    const img = page.image!;
    const copy = new Uint8Array(img.bytes.byteLength);
    copy.set(img.bytes);
    const imageBlob = new Blob([copy.buffer], { type: img.mimeType });
    approxBytes += copy.byteLength;

    const strokes: VaultStroke[] = page.strokes.map((s) => ({
      strokeId: s.strokeId,
      tool: s.tool,
      color: s.color,
      widthNorm: s.widthNorm,
      points: s.points.map((pt) => ({ x: pt.x, y: pt.y })),
    }));

    const correction = sanitizeVaultText(page.summary.correction, forbidden);
    const explanation = sanitizeVaultText(page.summary.explanation, forbidden);
    const followUpQuestion = sanitizeVaultText(page.summary.followUpQuestion, forbidden);
    const followUpAnswer = sanitizeVaultText(page.summary.followUpAnswer, forbidden);

    approxBytes +=
      correction.length +
      explanation.length +
      followUpQuestion.length +
      followUpAnswer.length +
      strokes.length * 80;

    return {
      pageId: `saved_p${index + 1}`,
      mimeType: img.mimeType,
      imageBlob,
      width: page.meta.width,
      height: page.meta.height,
      orientation: page.meta.orientation,
      strokes,
      correction,
      explanation,
      status: page.summary.resolution,
      ...(followUpQuestion ? { followUpQuestion } : {}),
      ...(followUpQuestion && followUpAnswer ? { followUpAnswer } : {}),
    };
  });

  const savedAt = Date.now();
  const rawTitle =
    input.title?.trim() ||
    pages.find((p) => p.correction.length > 0)?.correction.slice(0, 48) ||
    `Study deck (${pages.length} ${pages.length === 1 ? 'page' : 'pages'})`;

  return {
    vaultId: makeVaultId(),
    title: sanitizeVaultText(rawTitle, forbidden) || 'Saved study deck',
    savedAt,
    pageCount: pages.length,
    approxBytes,
    pages,
  };
}
