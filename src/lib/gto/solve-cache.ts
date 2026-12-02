/**
 * Flop solves kept in the browser (IndexedDB), so a flop solved once loads
 * instantly afterwards, across reloads and visits.
 *
 * The key hashes everything that decides the solution: the pot, both
 * starting ranges (they depend on the preflop line, not only on the pot),
 * the suit class of the flop, the target and the candidate bet trees. A
 * solution is stored under its own flop and shown in the user's suits by
 * relabelling, like library flops.
 *
 * Storage is a convenience: if IndexedDB is missing, blocked or full, every
 * call quietly does nothing and the flop is solved as before.
 */

import type { PostflopSolution } from "./postflop";

const DB_NAME = "gto-lab";
const STORE = "flop-solves";
/** Bump when stored solutions stop matching what the solver would return
 * (solver or schema changes); older entries are then never read again and
 * age out. */
export const CACHE_VERSION = 1;
/** Most recently used entries kept; a flop solve is ~0.1–1 MB. */
export const MAX_ENTRIES = 200;

interface Entry {
  key: string;
  usedAt: number;
  sol: PostflopSolution;
}

/** cyrb53: a fast 53-bit string hash, as 14 hex digits. */
export function hash53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, "0");
}

/** Everything that decides a browser flop solve. */
export interface FlopCacheParts {
  spot: string;
  /** suit-canonical flop (flops.ts `canonicalize`) */
  canon: string;
  pot: number;
  stack: number;
  /** per-class starting ranges, OOP then IP */
  ranges: [number[], number[]];
  target: number;
  trees: unknown;
}

export function flopCacheKey(p: FlopCacheParts): string {
  return `v${CACHE_VERSION}:${p.spot}|${p.canon}|${hash53(
    JSON.stringify([p.pot, p.stack, p.ranges, p.target, p.trees]),
  )}`;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: "key" });
        store.createIndex("usedAt", "usedAt");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/** Run `work` in one transaction; resolves when it commits (null on any
 * failure). */
async function withStore<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (v: T) => void) => void,
): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      let value: T | null = null;
      work(tx.objectStore(STORE), (v) => {
        value = v;
      });
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** The stored solution for `key`, or null. A hit counts as a use. */
export function loadFlopSolve(key: string): Promise<PostflopSolution | null> {
  return withStore<PostflopSolution>("readwrite", (store, done) => {
    const get = store.get(key);
    get.onsuccess = () => {
      const entry = get.result as Entry | undefined;
      if (!entry) return;
      done(entry.sol);
      store.put({ ...entry, usedAt: Date.now() });
    };
  });
}

/** Store `sol` under `key`, then drop the least recently used entries past
 * MAX_ENTRIES. */
export async function saveFlopSolve(
  key: string,
  sol: PostflopSolution,
): Promise<void> {
  await withStore<true>("readwrite", (store, done) => {
    const entry: Entry = { key, usedAt: Date.now(), sol };
    store.put(entry).onsuccess = () => {
      const count = store.count();
      count.onsuccess = () => {
        let extra = count.result - MAX_ENTRIES;
        if (extra <= 0) return done(true);
        const cursor = store.index("usedAt").openCursor();
        cursor.onsuccess = () => {
          const c = cursor.result;
          if (!c || extra <= 0) return done(true);
          c.delete();
          extra--;
          c.continue();
        };
      };
    };
  });
}

/** Remove every stored solve. */
export async function clearFlopSolves(): Promise<void> {
  await withStore<true>("readwrite", (store, done) => {
    store.clear().onsuccess = () => done(true);
  });
}
