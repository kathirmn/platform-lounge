import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { getStudyVault } from './db';
import type { VaultDeckRecord, VaultDeckSummary } from './types';

const VaultDeckViewer = lazy(() => import('./VaultDeckViewer'));

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function VaultSection({ onCount }: { onCount?: (n: number) => void }) {
  const [exportNow, setExportNow] = useState(false);
  const [decks, setDecks] = useState<readonly VaultDeckSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [openDeck, setOpenDeck] = useState<VaultDeckRecord | null>(null);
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
    if (full) {
      setOpenDeck(full);
    }
  };

  const handleDeleteDeck = async (vaultId: string) => {
    await getStudyVault().deleteDeck(vaultId);
    if (openDeck?.vaultId === vaultId) {
      setOpenDeck(null);
    }
    setStatusMessage('Deck removed from this device.');
    await refreshDecks();
  };

  const handleWipeAll = async () => {
    await getStudyVault().wipeAll();
    setOpenDeck(null);
    setDecks([]);
    setStatusMessage('All local study decks wiped from this device (0 decks remaining).');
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
          <p className="eyebrow">Offline Study Vault · Browser only</p>
          <h2 id="saved-decks-heading" className="section-title">
            Saved Offline Decks ({decks.length})
          </h2>
        </div>
        {decks.length > 0 && (
          <div className="canvas-meta-badges">
            <span className="badge badge-neutral" data-testid="vault-storage-usage">
              ~{formatBytes(totalBytes)} local
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={() => {
                void handleWipeAll();
              }}
              data-testid="vault-wipe-all"
            >
              Wipe all local data
            </button>
          </div>
        )}
      </div>

      <p className="panel-note">
        Decks you explicitly save stay strictly in this browser&apos;s IndexedDB and open offline.
        Names, room codes, invite links, and raw Blind Pin guesses are never saved.
      </p>

      {statusMessage && (
        <p className="feedback feedback-success" role="status" data-testid="vault-status-message">
          {statusMessage}
        </p>
      )}

      {openDeck ? (
        <Suspense fallback={<p className="muted-text">Opening saved deck…</p>}>
          <VaultDeckViewer
            deck={openDeck} exportNow={exportNow}
            onClose={() => { setOpenDeck(null); setExportNow(false); }}
            onDelete={(id) => {
              void handleDeleteDeck(id);
            }}
          />
        </Suspense>
      ) : loading ? (
        <p className="muted-text">Checking local vault…</p>
      ) : decks.length === 0 ? (
        <p className="muted-text" data-testid="vault-empty-state">
          No saved study decks on this device yet. Inside a Study Room, click &ldquo;Save deck to
          this device&rdquo; to keep an offline copy.
        </p>
      ) : (
        <ul className="vault-list" data-testid="vault-deck-list">
          {decks.map((deck) => (
            <li key={deck.vaultId} className="vault-item" data-testid="vault-deck-item">
              <div className="vault-item-meta">
                <strong>{deck.title}</strong><small>Offline</small>
                <span className="muted-text">
                  {deck.pageCount} {deck.pageCount === 1 ? 'page' : 'pages'} · ~
                  {formatBytes(deck.approxBytes)} · {new Date(deck.savedAt).toLocaleDateString()}
                </span>
              </div>
              <div className="action-row">
                <button className="btn btn-secondary btn-compact" onClick={() => { setExportNow(true); void handleOpenDeck(deck.vaultId); }}>PDF</button>
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  onClick={() => {
                    setExportNow(false); void handleOpenDeck(deck.vaultId);
                  }}
                  data-testid="vault-open-deck"
                >
                  Open
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => {
                    void handleDeleteDeck(deck.vaultId);
                  }}
                  data-testid="vault-delete-deck"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
