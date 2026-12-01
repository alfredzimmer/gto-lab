/**
 * Main-thread client for solver.worker.ts. One worker is reused across
 * solves (so the WASM module compiles once); it is only replaced when a
 * solve that is still running gets cancelled.
 */

import type { SolveSpec, SolverOutput } from "./streets";

export interface SolveProgress {
  iteration: number;
  pct_pot: number;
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

function getWorker(): Worker {
  worker ??= new Worker(new URL("./solver.worker.ts", import.meta.url), {
    type: "module",
  });
  return worker;
}

function cancelRunning() {
  if (!running) return;
  running.reject(new SolveCancelled());
  running = null;
  worker?.terminate(); // stop the work; a fresh worker is made on next use
  worker = null;
}

/** Solve `spec` in the browser. `onProgress` gets exploitability readings. */
export function solveInBrowser(
  spec: SolveSpec,
  onProgress: (p: SolveProgress) => void,
): { result: Promise<SolverOutput>; cancel: () => void } {
  cancelRunning();
  const w = getWorker();
  const id = nextId++;
  const result = new Promise<SolverOutput>((resolve, reject) => {
    running = { id, reject };
    w.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === "progress") {
        onProgress({ iteration: m.iteration, pct_pot: m.pct_pot });
        return;
      }
      running = null;
      if (m.type === "done") resolve(JSON.parse(m.output) as SolverOutput);
      else reject(new Error(m.message));
    };
    w.onerror = (e) => {
      running = null;
      worker = null; // a broken worker is not reused
      reject(new Error(e.message || "solver worker failed"));
    };
    w.postMessage({ id, spec });
  });
  return {
    result,
    cancel: () => {
      if (running?.id === id) cancelRunning();
    },
  };
}
