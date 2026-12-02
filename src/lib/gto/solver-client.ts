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
/** When the worker last said anything; it reports after every iteration. */
let lastHeard = 0;
/** A worker silent this long while busy is stuck (a step blocked or a
 * panicked pool): it's replaced. Flop iterations take ~0.3–3 s. */
const STUCK_MS = 45000;
let watchdog: ReturnType<typeof setInterval> | null = null;

/** Drop the worker (and with it its thread pool and memory); fail waiters. */
function resetWorker(message: string) {
  worker?.terminate();
  worker = null;
  if (watchdog) clearInterval(watchdog);
  watchdog = null;
  const hs = [...handlers.values()];
  handlers.clear();
  for (const h of hs) h({ type: "error", message });
}

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./solver.worker.ts", import.meta.url), {
    type: "module",
  });
  w.onmessage = (e: MessageEvent) => {
    lastHeard = Date.now();
    handlers.get(e.data.id)?.(e.data);
  };
  w.onerror = (e) => resetWorker(e.message || "solver worker failed");
  worker = w;
  lastHeard = Date.now();
  watchdog = setInterval(() => {
    if (running && Date.now() - lastHeard > STUCK_MS)
      resetWorker("the solver stopped responding; try again");
  }, 5000);
  return w;
}

function cancelRunning() {
  if (!running) return;
  const { id, reject } = running;
  running = null;
  handlers.delete(id);
  // A worker that hasn't spoken in a while may be stuck mid-step and would
  // never see the cancel (or the next solve): replace it instead.
  if (Date.now() - lastHeard > STUCK_MS / 3) resetWorker("replaced");
  else worker?.postMessage({ type: "cancel", id });
  reject(new SolveCancelled());
}

/**
 * Solve `spec` in the browser. With `trees` (richest first), the worker
 * picks the first whose storage fits its memory budget; the result's
 * `bet_tree` says which. `finish()` stops early and resolves with the
 * solution so far. `onPreview` gets the root's strategy as it converges.
 */
export function solveInBrowser(
  spec: SolveSpec,
  onProgress: (p: SolveProgress) => void,
  opts: {
    trees?: BetTree[];
    onPlan?: (p: SolvePlan) => void;
    /** the root decision's strategy so far, at most every ~1.5 s, between
     * iterations (a flop iteration can take seconds): `nodes` holds only
     * the root and carries no EVs */
    onPreview?: (out: SolverOutput) => void;
  } = {},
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
        if (m.type === "preview") {
          opts.onPreview?.(JSON.parse(m.output as string));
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
        if (m.type === "done") return resolve(JSON.parse(m.output as string));
        const message = m.message as string;
        // A Rust panic poisons the module (and may wedge the pool): start over.
        if (/unreachable|panicked/i.test(message)) resetWorker(message);
        reject(new Error(message));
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
