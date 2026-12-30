import { useCallback, useEffect, useState } from 'react';
import { getStudyVault } from './db';
import { exportVaultDeckToPdf } from './exportVaultDeck';
import type { VaultDeckRecord, VaultDeckSummary } from './types';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export interface VaultSectionProps {
  readonly onCount?: (n: number) => void;
  readonly onOpenDeck?: (deck: VaultDeckRecord) => void;
}

export function VaultSection({ onCount, onOpenDeck }: VaultSectionProps) {
  const [decks, setDecks] = useState<readonly VaultDeckSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => onCount?.(decks.length), [onCount, decks.length]);

  const refreshDecks = useCallback(async () => {
    setLoading(true);
    try {
      const list = await getStudyVault().listDecks();
      setDecks(list);
      if (list.length > 0 && typeof navigator !== 'undefined' && navigator.onLine) {
        // Warm offline viewer & PDF exporter chunks so they work when the device later goes offline.
        void import('./VaultDeckViewer').catch(() => undefined);
        void import('@platform-lounge/export').catch(() => undefined);
      }
    } catch {
      setDecks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshDecks();
  }, [refreshDecks]);

  const handleOpenDeck = async (vaultId: string) => {
    setStatusMessage(null);
    const full = await getStudyVault().getDeck(vaultId);
    if (full && onOpenDeck) {
      onOpenDeck(full);
    }
  };

  const handleExportFromList = async (vaultId: string) => {
    setExportingId(vaultId);
    setStatusMessage(null);
    try {
      const full = await getStudyVault().getDeck(vaultId);
      if (!full) return;
      await exportVaultDeckToPdf(full);
      setStatusMessage('Offline PDF exported.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not export offline PDF.');
    } finally {
      setExportingId(null);
    }
  };

  const totalBytes = decks.reduce((sum, d) => sum + d.approxBytes, 0);

  return (
    <section
      className="card vault-section"
      aria-labelledby="saved-decks-heading"
      data-testid="vault-section"
    >
      <div className="panel-header">
        <div>
          <h2 id="saved-decks-heading" className="section-title">
            Saved Offline Decks ({decks.length})
          </h2>
        </div>
        {decks.length > 0 && (
          <span className="badge badge-neutral" data-testid="vault-storage-usage">
            ~{formatBytes(totalBytes)} local
          </span>
        )}
      </div>

      {statusMessage && (
        <p className="feedback feedback-success" role="status" data-testid="vault-status-message">
          {statusMessage}
        </p>
      )}

      {loading ? (
        <p className="muted-text">Checking local vault…</p>
      ) : decks.length === 0 ? (
        <p className="muted-text" data-testid="vault-empty-state">
          No saved study decks on this device yet. Inside a Study Room, click &ldquo;Save to
          Vault&rdquo; to keep an offline copy.
        </p>
      ) : (
        <ul className="vault-list" data-testid="vault-deck-list">
          {decks.map((deck) => (
            <li key={deck.vaultId} className="vault-item" data-testid="vault-deck-item">
              <div className="vault-item-meta">
                <strong>{deck.title}</strong>
                <span className="muted-text">
                  {deck.pageCount} {deck.pageCount === 1 ? 'page' : 'pages'} · ~
                  {formatBytes(deck.approxBytes)} · {new Date(deck.savedAt).toLocaleDateString()} ·
                  Offline
                </span>
              </div>
              <div className="action-row" style={{ margin: 0 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  disabled={exportingId === deck.vaultId}
                  onClick={() => {
                    void handleExportFromList(deck.vaultId);
                  }}
                  data-testid="vault-list-export-pdf"
                >
                  {exportingId === deck.vaultId ? 'Exporting…' : 'PDF'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  onClick={() => {
                    void handleOpenDeck(deck.vaultId);
                  }}
                  data-testid="vault-open-deck"
                >
                  Open
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
