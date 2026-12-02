/// <reference lib="webworker" />
/**
 * One thread of the multithreaded solver's rayon pool (see solver.worker.ts).
 * Instantiates the threaded WASM build on the shared memory it is sent, says
 * it's ready, then runs pool work until the solver worker goes away.
 */

import initMt, { run_pool_thread } from "./wasm/postflop_rs_mt.js";

self.onmessage = async (
  e: MessageEvent<{ module: WebAssembly.Module; memory: WebAssembly.Memory }>,
) => {
  await initMt({ module_or_path: e.data.module, memory: e.data.memory });
  self.postMessage("ready");
  run_pool_thread(); // blocks for the pool's life
};
