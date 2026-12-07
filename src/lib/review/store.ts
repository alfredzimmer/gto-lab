/**
 * Imported hands, kept in the browser (IndexedDB): private, no server.
 * Each hand is stored under its site + hand id, so importing the same file
 * twice, or overlapping exports, never duplicates a hand.
 */

import type { ParsedHand } from "./pokerstars";

const DB_NAME = "gto-lab-hands";
const STORE = "hands";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("this browser has no IndexedDB"));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("can't open IndexedDB"));
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
  });
}

/** Add hands not stored yet; returns how many were new and how many known. */
export async function importHands(
  hands: ParsedHand[],
): Promise<{ added: number; duplicates: number }> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  let added = 0;
  let duplicates = 0;
  const seen = new Set<string>();
  for (const h of hands) {
    if (seen.has(h.key)) {
      duplicates++;
      continue;
    }
    seen.add(h.key);
    // add() fails on an existing key: count it as a duplicate instead of
    // aborting the whole import.
    const req = store.add(h);
    req.onsuccess = () => {
      added++;
    };
    req.onerror = (e) => {
      e.preventDefault();
      e.stopPropagation();
      duplicates++;
    };
  }
  await done(tx);
  return { added, duplicates };
}

/** Every stored hand, oldest first (by the hand's own date, then id). */
export async function allHands(): Promise<ParsedHand[]> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readonly");
  const req = tx.objectStore(STORE).getAll();
  await done(tx);
  return (req.result as ParsedHand[]).sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
}

export async function clearHands(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).clear();
  await done(tx);
}
