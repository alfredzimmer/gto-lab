/// <reference lib="webworker" />
/**
 * Runs the WASM postflop solver off the main thread. Messages:
 *   in:  { id, spec }                       start a solve
 *   out: { id, type: "progress", iteration, pct_pot }
 *        { id, type: "done", output }       output = solver JSON (string)
 *        { id, type: "error", message }
 * Iterations run in small steps so progress streams and the worker can be
 * terminated between steps.
 */

import init, { WasmSolver } from "./wasm/postflop_rs.js";

let ready: Promise<unknown> | null = null;

self.onmessage = async (e: MessageEvent<{ id: number; spec: unknown }>) => {
  const { id, spec } = e.data;
  try {
    // Absolute URL: bundler-rewritten relative URLs don't resolve in a worker.
    ready ??= init({
      module_or_path: new URL(
        "/wasm/postflop_rs_bg.wasm",
        self.location.origin,
      ),
    });
    await ready;
    const solver = new WasmSolver(JSON.stringify(spec));
    while (!solver.done()) {
      const reports = JSON.parse(solver.step(5)) as {
        iteration: number;
        pct_pot: number;
      }[];
      for (const r of reports) {
        self.postMessage({
          id,
          type: "progress",
          iteration: r.iteration,
          pct_pot: r.pct_pot,
        });
      }
    }
    self.postMessage({ id, type: "done", output: solver.output() });
    solver.free();
  } catch (err) {
    self.postMessage({ id, type: "error", message: String(err) });
  }
};
