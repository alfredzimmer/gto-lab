/**
 * Main-thread client for solver.worker.ts. One worker per page; starting a
 * new solve cancels the previous one by restarting the worker.
 */

import type { SolveSpec, SolverOutput } from "./streets";

export interface SolveProgress {
  iteration: number;
  pct_pot: number;
}

let worker: Worker | null = null;
let nextId = 1;

function fresh(): Worker {
  worker?.terminate();
  worker = new Worker(new URL("./solver.worker.ts", import.meta.url), {
    type: "module",
  });
  return worker;
}

/** Solve `spec` in the browser. `onProgress` gets exploitability readings. */
export function solveInBrowser(
  spec: SolveSpec,
  onProgress: (p: SolveProgress) => void,
): { result: Promise<SolverOutput>; cancel: () => void } {
  const w = fresh();
  const id = nextId++;
  let settled = false;
  const result = new Promise<SolverOutput>((resolve, reject) => {
    w.onmessage = (e: MessageEvent) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === "progress")
        onProgress({ iteration: m.iteration, pct_pot: m.pct_pot });
      else if (m.type === "done") {
        settled = true;
        resolve(JSON.parse(m.output) as SolverOutput);
      } else if (m.type === "error") {
        settled = true;
        reject(new Error(m.message));
      }
    };
    w.onerror = (e) => {
      settled = true;
      reject(new Error(e.message || "solver worker failed"));
    };
    w.postMessage({ id, spec });
  });
  return {
    result,
    cancel: () => {
      if (!settled && worker === w) {
        w.terminate();
        worker = null;
      }
    },
  };
}
