// Offline copy of the last successful reads, so the app still shows your shoots,
// tickets, edits and hours when the phone has no signal. One small IndexedDB store,
// keyed by what was read (e.g. "tickets", "hours:<person>:<from>").
//
// Only reads the signed-in person could already see are stored, on their own device.
// The copy is cleared on sign-out (clearOffline) so the next person on a shared phone
// doesn't see it.

import type { ReadCache } from './net';

const DB = 'crewhub-offline';
const STORE = 'reads';

// One connection for the app's lifetime (F69: every read is saved now, so no reopen per write).
let conn: Promise<IDBDatabase | null> | null = null;
function open(): Promise<IDBDatabase | null> {
  conn ??= openDb();
  return conn;
}
function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { conn = null; }; // the browser closed it: open a new one next time
      db.onversionchange = () => { db.close(); conn = null; };
      resolve(db);
    };
    req.onerror = () => resolve(null); // private mode etc.: just don't cache
  });
}

async function put(key: string, value: unknown): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ value, at: Date.now() }, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function get<T>(key: string): Promise<{ value: T; at: number } | null> {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as { value: T; at: number }) ?? null);
    req.onerror = () => resolve(null);
  });
}

// When the app is showing saved data, this holds when it was saved (for the banner).
export let showingSavedSince: number | null = null;

/**
 * Wrap a read: `fresh` is what the server returned (null when the request failed).
 * Success → save it and return it. Failure → return the last saved copy, or `fallback`.
 */
export async function remember<T>(key: string, fresh: T | null, fallback: T): Promise<T> {
  if (fresh !== null) {
    void put(key, fresh);
    return fresh;
  }
  const saved = await get<T>(key);
  if (saved) {
    showingSavedSince = showingSavedSince === null ? saved.at : Math.min(showingSavedSince, saved.at);
    return saved.value;
  }
  return fallback;
}

// Called at the start of every redraw so the banner only shows when this draw used saved data.
export function resetSavedFlag(): void {
  showingSavedSince = null;
}

export async function clearOffline(): Promise<void> {
  const db = await open();
  if (!db) return;
  db.transaction(STORE, 'readwrite').objectStore(STORE).clear();
}

/** The last saved copy of a read, without touching the network or the "offline" banner. */
export async function peek<T>(key: string): Promise<T | null> {
  const saved = await get<T>(key);
  return saved ? saved.value : null;
}

// Screen snapshots: the HTML of the last time a tab was drawn, shown (read only) the moment
// the tab opens while fresh data loads. Same store as the reads, so sign-out clears it too.
export const saveSnap = (key: string, html: string): Promise<void> => put('snap:' + key, html);
export const loadSnap = (key: string): Promise<string | null> => peek<string>('snap:' + key);

// ---------------------------------------------------------------- every read, saved (F69)

// net.ts saves each good read answer here (key "net:<method> <url> <body>") and gives the last
// one back when the network fails, so every screen opens read only with no signal, not just
// the ones that call remember(). Same store, so sign-out clears it too. Answers older than
// 14 days are dropped once per app load.
const NET_KEEP_MS = 14 * 24 * 3600e3;
let pruned = false;
async function pruneNet(): Promise<void> {
  pruned = true;
  const db = await open();
  if (!db) return;
  const tx = db.transaction(STORE, 'readwrite');
  const range = IDBKeyRange.bound('net:', 'net:\uffff');
  const req = tx.objectStore(STORE).openCursor(range);
  req.onsuccess = () => {
    const c = req.result;
    if (!c) return;
    if (Date.now() - ((c.value as { at?: number })?.at ?? 0) > NET_KEEP_MS) c.delete();
    c.continue();
  };
}

export const readCache: ReadCache = {
  put(key, body, status, headers) {
    if (!pruned) void pruneNet();
    void put('net:' + key, { body, status, headers });
  },
  async get(key) {
    const saved = await get<{ body: string; status: number; headers: Record<string, string> }>('net:' + key);
    return saved ? { ...saved.value, at: saved.at } : null;
  },
  used(at) {
    showingSavedSince = showingSavedSince === null ? at : Math.min(showingSavedSince, at);
  },
};
