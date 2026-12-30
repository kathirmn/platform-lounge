import type { VaultDeckRecord, VaultDeckSummary } from './types';

export const VAULT_DB_NAME = 'platform-lounge-vault';
export const VAULT_DB_VERSION = 1;
export const VAULT_STORE_NAME = 'decks';

export interface VaultStorageAdapter {
  saveDeck(deck: VaultDeckRecord): Promise<void>;
  listDecks(): Promise<VaultDeckSummary[]>;
  getDeck(vaultId: string): Promise<VaultDeckRecord | null>;
  deleteDeck(vaultId: string): Promise<void>;
  wipeAll(): Promise<void>;
}

function toSummary(deck: VaultDeckRecord): VaultDeckSummary {
  return {
    vaultId: deck.vaultId,
    title: deck.title,
    savedAt: deck.savedAt,
    pageCount: deck.pageCount,
    approxBytes: deck.approxBytes,
  };
}

function openVaultDatabase(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
        db.createObjectStore(VAULT_STORE_NAME, { keyPath: 'vaultId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open local study vault.'));
  });
}

/**
 * Creates a browser IndexedDB adapter for the offline Study Vault.
 * Zero server/network storage — all data stays strictly inside the user's browser.
 */
export function createIndexedDbVault(idb: IDBFactory): VaultStorageAdapter {
  return {
    async saveDeck(deck: VaultDeckRecord): Promise<void> {
      const db = await openVaultDatabase(idb);
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
          tx.objectStore(VAULT_STORE_NAME).put(deck);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('Failed to save study deck locally.'));
          tx.onabort = () => reject(tx.error ?? new Error('Vault save transaction aborted.'));
        });
      } finally {
        db.close();
      }
    },

    async listDecks(): Promise<VaultDeckSummary[]> {
      const db = await openVaultDatabase(idb);
      try {
        const records = await new Promise<VaultDeckRecord[]>((resolve, reject) => {
          const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
          const req = tx.objectStore(VAULT_STORE_NAME).getAll();
          req.onsuccess = () => resolve((req.result as VaultDeckRecord[]) ?? []);
          req.onerror = () => reject(req.error ?? new Error('Failed to read local study vault.'));
        });
        return records
          .map(toSummary)
          .sort((a, b) => b.savedAt - a.savedAt);
      } finally {
        db.close();
      }
    },

    async getDeck(vaultId: string): Promise<VaultDeckRecord | null> {
      const db = await openVaultDatabase(idb);
      try {
        return await new Promise<VaultDeckRecord | null>((resolve, reject) => {
          const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
          const req = tx.objectStore(VAULT_STORE_NAME).get(vaultId);
          req.onsuccess = () => resolve((req.result as VaultDeckRecord | undefined) ?? null);
          req.onerror = () => reject(req.error ?? new Error('Failed to open saved deck.'));
        });
      } finally {
        db.close();
      }
    },

    async deleteDeck(vaultId: string): Promise<void> {
      const db = await openVaultDatabase(idb);
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
          tx.objectStore(VAULT_STORE_NAME).delete(vaultId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('Failed to delete saved deck.'));
        });
      } finally {
        db.close();
      }
    },

    async wipeAll(): Promise<void> {
      // Clear store first, then delete the IndexedDB database cleanly.
      try {
        const db = await openVaultDatabase(idb);
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
            tx.objectStore(VAULT_STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error('Failed to clear vault.'));
          });
        } finally {
          db.close();
        }
      } catch {
        // Proceed to deleteDatabase even if open failed.
      }
      await new Promise<void>((resolve, reject) => {
        const req = idb.deleteDatabase(VAULT_DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error ?? new Error('Failed to wipe local vault.'));
        req.onblocked = () => resolve();
      });
    },
  };
}

/**
 * In-memory fallback adapter used when `indexedDB` is unavailable (e.g., JSDOM unit tests).
 */
export function createMemoryVault(): VaultStorageAdapter {
  const store = new Map<string, VaultDeckRecord>();
  return {
    async saveDeck(deck) {
      store.set(deck.vaultId, deck);
    },
    async listDecks() {
      return [...store.values()].map(toSummary).sort((a, b) => b.savedAt - a.savedAt);
    },
    async getDeck(vaultId) {
      return store.get(vaultId) ?? null;
    },
    async deleteDeck(vaultId) {
      store.delete(vaultId);
    },
    async wipeAll() {
      store.clear();
    },
  };
}

let cachedDefaultVault: VaultStorageAdapter | null = null;

export function getStudyVault(): VaultStorageAdapter {
  if (cachedDefaultVault) {
    return cachedDefaultVault;
  }
  if (typeof indexedDB !== 'undefined') {
    cachedDefaultVault = createIndexedDbVault(indexedDB);
  } else {
    cachedDefaultVault = createMemoryVault();
  }
  return cachedDefaultVault;
}
