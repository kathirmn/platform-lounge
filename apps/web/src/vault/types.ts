import type {
  CorrectionResolution,
  DisplayRotation,
  DrawableInkTool,
  Point2D,
} from '@platform-lounge/ink';

/**
 * Sanitized ink stroke stored in the local IndexedDB Study Vault.
 * Intentionally omits `authorPeerId` and timestamps so participant identity
 * never persists in local storage.
 */
export interface VaultStroke {
  readonly strokeId: string;
  readonly tool: DrawableInkTool;
  readonly color: string;
  readonly widthNorm: number;
  readonly points: readonly Point2D[];
}

export interface VaultPageRecord {
  readonly pageId: string;
  readonly mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly imageBlob: Blob;
  readonly width: number;
  readonly height: number;
  readonly orientation: DisplayRotation;
  readonly strokes: readonly VaultStroke[];
  readonly correction: string;
  readonly explanation: string;
  readonly status: CorrectionResolution;
  readonly followUpQuestion?: string;
  readonly followUpAnswer?: string;
}

export interface VaultDeckRecord {
  readonly vaultId: string;
  readonly title: string;
  readonly savedAt: number;
  readonly pageCount: number;
  readonly approxBytes: number;
  readonly pages: readonly VaultPageRecord[];
}

export interface VaultDeckSummary {
  readonly vaultId: string;
  readonly title: string;
  readonly savedAt: number;
  readonly pageCount: number;
  readonly approxBytes: number;
}
