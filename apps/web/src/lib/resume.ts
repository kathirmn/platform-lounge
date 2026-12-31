import type { PeerRole } from '@platform-lounge/protocol';
import type { DraftState } from '../deck/draftTray';

/**
 * What a reload needs to return to the room. The session lives in this tab's
 * sessionStorage only; unpublished drafts stay on this device in IndexedDB.
 * Both are removed on leave, kick or room expiry.
 */
export interface StoredSession {
  readonly roomCode: string;
  readonly peerId: string;
  readonly role: PeerRole;
  readonly nickname: string;
  readonly sessionToken: string;
  readonly inviteUrl: string | null;
  readonly expiresAt: number;
}

const SESSION_KEY = 'platform-lounge-session';
const DB_NAME = 'platform-lounge-drafts';
const STORE = 'drafts';

export function saveSession(session: StoredSession): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage can be unavailable; a reload then asks for the invite again.
  }
}

export function loadSession(roomCode: string): StoredSession | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null') as StoredSession | null;
    if (stored && stored.expiresAt <= Date.now()) clearSession();
    return stored && stored.roomCode === roomCode && stored.expiresAt > Date.now() ? stored : null;
  } catch {
    return null;
  }
}

export function clearSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Nothing was stored.
  }
}

interface DraftRecord {
  readonly expiresAt: number;
  readonly drafts: DraftState;
}

export const draftKey = (s: { roomCode: string; peerId: string }) => `${s.roomCode}:${s.peerId}`;

let connection: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => {
      connection = null;
      reject(open.error);
    };
  });
  return connection;
}

async function withStore<T>(run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  // One cached connection, so a write starts at once and survives a quick reload.
  const db = await openDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request ? request.result : undefined);
    tx.onerror = () => reject(tx.error);
  });
}

export function saveDrafts(key: string, expiresAt: number, drafts: DraftState): void {
  const empty = drafts.tray.length === 0 && drafts.incoming.length === 0;
  void withStore((store) => {
    if (empty) store.delete(key);
    else store.put({ expiresAt, drafts } satisfies DraftRecord, key);
  }).catch(() => undefined);
}

export async function loadDrafts(key: string): Promise<DraftState | null> {
  try {
    const record = await withStore<DraftRecord | undefined>((store) => store.get(key));
    return record && record.expiresAt > Date.now() ? record.drafts : null;
  } catch {
    return null;
  }
}

/** Drops drafts whose room has expired. */
export function purgeExpiredDrafts(): void {
  void withStore((store) => {
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      if ((at.value as DraftRecord).expiresAt <= Date.now()) at.delete();
      at.continue();
    };
  }).catch(() => undefined);
}
