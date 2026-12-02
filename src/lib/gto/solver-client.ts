/**
 * Main-thread client for solver.worker.ts. One worker serves every solve and
 * lives for the page (so the WASM module and its thread pool start once).
 * A new solve supersedes a running one: the old one is cancelled in the
 * worker between iterations and its promise rejects with SolveCancelled.
 */

import type { BetTree } from "./postflop";
import type { SolveSpec, SolverOutput } from "./streets";

export interface SolveProgress {
  iteration: number;
  /** null between exploitability readings */
  pct_pot: number | null;
}

export interface SolvePlan {
  /** solver threads (1 = single-threaded fallback) */
  threads: number;
  /** regret + strategy storage, bytes */
  bytes: number;
  tree: BetTree;
}

/** Rejection reason for a solve that was cancelled. */
export class SolveCancelled extends Error {
  constructor() {
    super("solve cancelled");
    this.name = "SolveCancelled";
  }
}

let worker: Worker | null = null;
let running: { id: number; reject: (e: Error) => void } | null = null;
let nextId = 1;
const handlers = new Map<number, (m: Record<string, unknown>) => void>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./solver.worker.ts", import.meta.url), {
    type: "module",
  });
  w.onmessage = (e: MessageEvent) => handlers.get(e.data.id)?.(e.data);
  w.onerror = (e) => {
    // A broken worker is not reused; fail whatever was waiting on it.
    worker = null;
    for (const h of handlers.values())
      h({ type: "error", message: e.message || "solver worker failed" });
    handlers.clear();
  };
  worker = w;
  return w;
}

function cancelRunning() {
  if (!running) return;
  const { id, reject } = running;
  running = null;
  handlers.delete(id);
  worker?.postMessage({ type: "cancel", id });
  reject(new SolveCancelled());
}

/**
 * Solve `spec` in the browser. With `trees` (richest first), the worker
 * picks the first whose storage fits its memory budget; the result's
 * `bet_tree` says which. `finish()` stops early and resolves with the
 * solution so far.
 */
export function solveInBrowser(
  spec: SolveSpec,
  onProgress: (p: SolveProgress) => void,
  opts: { trees?: BetTree[]; onPlan?: (p: SolvePlan) => void } = {},
): {
  result: Promise<SolverOutput & { bet_tree: BetTree }>;
  cancel: () => void;
  finish: () => void;
} {
  cancelRunning();
  const w = getWorker();
  const id = nextId++;
  const result = new Promise<SolverOutput & { bet_tree: BetTree }>(
    (resolve, reject) => {
      running = { id, reject };
      handlers.set(id, (m) => {
        if (m.type === "plan") {
          opts.onPlan?.(m as unknown as SolvePlan);
          return;
        }
        if (m.type === "progress") {
          onProgress({
            iteration: m.iteration as number,
            pct_pot: m.pct_pot as number | null,
          });
          return;
        }
        handlers.delete(id);
        if (running?.id === id) running = null;
        if (m.type === "done") resolve(JSON.parse(m.output as string));
        else reject(new Error(m.message as string));
      });
      w.postMessage({ type: "solve", id, spec, trees: opts.trees });
    },
  );
  return {
    result,
    cancel: () => {
      if (running?.id === id) cancelRunning();
    },
    finish: () => {
      if (running?.id === id) w.postMessage({ type: "finish", id });
    },
  };
}

/* ---------- range equity (separate worker, never waits behind a solve) ---------- */

export interface EquityOutput {
  /** combo indices per player */
  hands: [number[], number[]];
  /** equity per hand, 0..1 (NaN when the hand meets no live opponent hand) */
  equity: [number[], number[]];
}

let equityWorker: Worker | null = null;
let equityPending: ((e: Error) => void) | null = null;
let equityId = 1_000_000;

/**
 * Each player's per-hand equity vs the other's weighted range on `board`.
 * A new request supersedes one still running (its worker is terminated and
 * its promise rejects with SolveCancelled), so stale work never delays the
 * current line.
 */
export function rangeEquityInBrowser(spec: {
  board: string;
  oop: number[];
  ip: number[];
}): Promise<EquityOutput> {
  if (equityPending) {
    equityPending(new SolveCancelled());
    equityPending = null;
    equityWorker?.terminate();
    equityWorker = null;
  }
  equityWorker ??= new Worker(new URL("./solver.worker.ts", import.meta.url), {
    type: "module",
  });
  const w = equityWorker;
  const id = equityId++;
  return new Promise((resolve, reject) => {
    equityPending = reject;
    w.onmessage = (e: MessageEvent) => {
      if (e.data.id !== id) return;
      equityPending = null;
      if (e.data.type === "done")
        resolve(JSON.parse(e.data.output) as EquityOutput);
      else reject(new Error(e.data.message));
    };
    w.onerror = (e) => {
      equityPending = null;
      equityWorker = null; // don't reuse a broken worker
      reject(new Error(e.message || "equity worker failed"));
    };
    w.postMessage({ type: "equity", id, spec });
  });
}
