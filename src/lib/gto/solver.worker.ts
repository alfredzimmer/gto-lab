/// <reference lib="webworker" />
/**
 * Runs the WASM postflop solver off the main thread. Messages:
 *   in:  { id, spec, kind? }                kind "solve" (default) or "equity"
 *   out: { id, type: "progress", iteration, pct_pot }
 *        { id, type: "done", output }       output = solver JSON (string)
 *        { id, type: "error", message }
 * Iterations run in small steps so progress streams and the worker can be
 * terminated between steps. The module is initialised once per worker.
 */

import init, {
  WasmSolver,
  last_panic,
  range_equity,
} from "./wasm/postflop_rs.js";

let ready: Promise<unknown> | null = null;

self.onmessage = async (
  e: MessageEvent<{ id: number; spec: unknown; kind?: "solve" | "equity" }>,
) => {
  const { id, spec, kind = "solve" } = e.data;
  let solver: WasmSolver | null = null;
  try {
    // Absolute URL: bundler-rewritten relative URLs don't resolve in a worker.
    ready ??= init({
      module_or_path: new URL(
        "/wasm/postflop_rs_bg.wasm",
        self.location.origin,
      ),
    });
    await ready;
    if (kind === "equity") {
      self.postMessage({
        id,
        type: "done",
        output: range_equity(JSON.stringify(spec)),
      });
      return;
    }
    solver = new WasmSolver(JSON.stringify(spec));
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
  } catch (err) {
    // A Rust panic surfaces as "unreachable"; the panic hook kept the message.
    let panic = "";
    try {
      panic = last_panic();
    } catch {
      // module never initialised
    }
    self.postMessage({
      id,
      type: "error",
      message: panic ? `${err} (${panic})` : String(err),
    });
  } finally {
    try {
      solver?.free();
    } catch {
      // already freed or module poisoned by a panic
    }
  }
};
