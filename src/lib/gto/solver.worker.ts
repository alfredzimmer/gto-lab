/// <reference lib="webworker" />
/**
 * Runs the WASM postflop solver off the main thread.
 *
 * Two builds of the same solver:
 * - postflop_rs_mt: multithreaded (rayon over Web Workers sharing memory).
 *   Used for solves when the page is cross-origin isolated, which
 *   SharedArrayBuffer requires (next.config.ts sends the headers).
 * - postflop_rs: single-threaded fallback, and always used for equity.
 *
 * Messages in:
 *   { type: "solve", id, spec, trees? }   trees: bet trees, richest first; the
 *                                         first whose storage fits the memory
 *                                         budget is used (else the last)
 *   { type: "equity", id, spec }
 *   { type: "finish", id }                stop early, return the solution so far
 *   { type: "cancel", id }                drop the solve
 * Messages out:
 *   { id, type: "plan", threads, bytes, tree }      before the first iteration
 *   { id, type: "progress", iteration, pct_pot }    pct_pot null between readings
 *   { id, type: "preview", output }                 the root decision's strategy
 *                                                   so far (solver JSON, root
 *                                                   node only, no EVs), at
 *                                                   most every PREVIEW_MS,
 *                                                   between iterations
 *   { id, type: "done", output }                    solver JSON (string), with
 *                                                   the bet tree used added
 *   { id, type: "error", message }
 *
 * The solve loop yields to the event loop after every step, so "finish",
 * "cancel" and a newer "solve" are handled between iterations. The worker
 * (and its thread pool) lives across solves.
 */

import initSt, * as st from "./wasm/postflop_rs.js";
import initMt, * as mt from "./wasm/postflop_rs_mt.js";

type Lib = Pick<
  typeof st,
  "WasmSolver" | "last_panic" | "estimate_bytes" | "range_equity"
>;

/** Regret + strategy storage allowed for one solve (the rest of the solver
 * is small next to it). WebAssembly memory tops out at 4 GB. */
const BUDGET_MT = 1.7e9;
/** Single-threaded solves are ~5x slower, so they get smaller trees. */
const BUDGET_ST = 0.9e9;
/** Storage beyond which a solve can't fit in 4 GB of WebAssembly memory. */
const HARD_LIMIT = 3.2e9;

/** Least time between a running solve's root-strategy previews (sent
 * between iterations, so a slow iteration spaces them further). Each preview
 * only normalizes the root's strategy sums, so it costs next to nothing. */
const PREVIEW_MS = 1500;

const origin = self.location.origin;

let stLib: Promise<Lib> | null = null;
let mtLib: Promise<{ lib: Lib; threads: number }> | null = null;

function loadSt(): Promise<Lib> {
  stLib ??= initSt({
    module_or_path: new URL("/wasm/postflop_rs_bg.wasm", origin),
  }).then(() => st);
  return stLib;
}

async function startMt(): Promise<{ lib: Lib; threads: number }> {
  const module = await WebAssembly.compileStreaming(
    fetch(new URL("/wasm/postflop_rs_mt_bg.wasm", origin)),
  );
  const exports = await initMt({ module_or_path: module });
  const memory = (exports as unknown as { memory: WebAssembly.Memory }).memory;
  // This worker blocks while the pool works, so leave it one core.
  const threads = Math.max(
    1,
    Math.min(16, (self.navigator.hardwareConcurrency || 4) - 1),
  );
  if (!mt.prepare_pool(threads)) throw new Error("thread pool already set up");
  const spawned: Worker[] = [];
  const started = Promise.all(
    Array.from(
      { length: threads },
      () =>
        new Promise<void>((resolve, reject) => {
          const w = new Worker(
            new URL("./solver-thread.worker.ts", import.meta.url),
            { type: "module" },
          );
          spawned.push(w);
          w.onmessage = (e: MessageEvent<{ ok: boolean; error?: string }>) =>
            e.data.ok
              ? resolve()
              : reject(new Error(e.data.error || "thread failed"));
          w.onerror = (e) => reject(new Error(e.message || "thread failed"));
          w.postMessage({ module, memory });
        }),
    ),
  );
  // A thread that never reports would otherwise leave every solve waiting.
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("solver threads didn't start")), 20000),
  );
  try {
    await Promise.race([started, timeout]);
  } catch (e) {
    for (const w of spawned) w.terminate();
    throw e;
  }
  if (!mt.build_pool()) throw new Error("thread pool already built");
  return { lib: mt, threads };
}

/** The multithreaded build when possible, else the single-threaded one. */
async function loadSolver(): Promise<{ lib: Lib; threads: number }> {
  if (self.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined") {
    mtLib ??= startMt();
    try {
      return await mtLib;
    } catch (e) {
      console.warn("threaded solver unavailable, using one thread:", e);
    }
  }
  return { lib: await loadSt(), threads: 1 };
}

let current = 0;
const finishing = new Set<number>();

const yieldNow = () => new Promise((r) => setTimeout(r, 0));

function panicText(lib: Lib | null, err: unknown): string {
  // A Rust panic surfaces as "unreachable"; the panic hook kept the message.
  let panic = "";
  try {
    panic = lib?.last_panic() ?? "";
  } catch {
    // module never initialised
  }
  return panic ? `${err} (${panic})` : String(err);
}

async function solve(
  id: number,
  spec: Record<string, unknown>,
  trees: unknown[] | undefined,
) {
  current = id;
  let lib: Lib | null = null;
  let solver: st.WasmSolver | null = null;
  try {
    const loaded = await loadSolver();
    lib = loaded.lib;
    if (current !== id) return;
    const budget = loaded.threads > 1 ? BUDGET_MT : BUDGET_ST;
    const options = trees?.length ? trees : [spec.bet_tree];
    let tree = options[options.length - 1];
    let bytes = 0;
    for (const t of options) {
      bytes = lib.estimate_bytes(JSON.stringify({ ...spec, bet_tree: t }));
      tree = t;
      if (bytes <= budget) break;
    }
    // WebAssembly memory stops at 4 GB; past this the allocation would abort.
    if (bytes > HARD_LIMIT)
      throw new Error(
        `even the leanest tree needs ${(bytes / 1e9).toFixed(1)} GB, more than the browser can hold`,
      );
    self.postMessage({
      id,
      type: "plan",
      threads: loaded.threads,
      bytes,
      tree,
    });
    await yieldNow();
    if (current !== id) return;
    solver = new lib.WasmSolver(JSON.stringify({ ...spec, bet_tree: tree }));
    let lastPreview = Date.now();
    while (!solver.done()) {
      if (current !== id) return;
      if (finishing.has(id)) {
        solver.finish();
        break;
      }
      // One iteration per step: a flop iteration can take seconds, and
      // finish/cancel/new solves are only seen between steps.
      const reports = JSON.parse(solver.step(1)) as {
        iteration: number;
        pct_pot: number;
      }[];
      if (reports.length)
        for (const r of reports)
          self.postMessage({
            id,
            type: "progress",
            iteration: r.iteration,
            pct_pot: r.pct_pot,
          });
      else
        self.postMessage({
          id,
          type: "progress",
          iteration: solver.iterations(),
          pct_pot: null,
        });
      if (!solver.done() && Date.now() - lastPreview >= PREVIEW_MS) {
        lastPreview = Date.now();
        const pv = solver.preview();
        self.postMessage({
          id,
          type: "preview",
          output: `{"bet_tree":${JSON.stringify(tree)},${pv.slice(1)}`,
        });
      }
      await yieldNow();
    }
    const out = solver.output();
    self.postMessage({
      id,
      type: "done",
      output: `{"bet_tree":${JSON.stringify(tree)},${out.slice(1)}`,
    });
  } catch (err) {
    self.postMessage({ id, type: "error", message: panicText(lib, err) });
  } finally {
    finishing.delete(id);
    try {
      solver?.free();
    } catch {
      // already freed or module poisoned by a panic
    }
  }
}

async function equity(id: number, spec: unknown) {
  let lib: Lib | null = null;
  try {
    lib = await loadSt();
    self.postMessage({
      id,
      type: "done",
      output: lib.range_equity(JSON.stringify(spec)),
    });
  } catch (err) {
    self.postMessage({ id, type: "error", message: panicText(lib, err) });
  }
}

self.onmessage = (
  e: MessageEvent<{
    type: "solve" | "equity" | "finish" | "cancel";
    id: number;
    spec?: Record<string, unknown>;
    trees?: unknown[];
  }>,
) => {
  const { type, id, spec, trees } = e.data;
  if (type === "solve" && spec) solve(id, spec, trees);
  else if (type === "equity") equity(id, spec);
  else if (type === "finish") finishing.add(id);
  else if (type === "cancel" && current === id) current = 0;
};
