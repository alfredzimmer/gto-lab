//! Browser binding: a stepping solver driven from a Web Worker
//! (src/lib/gto/solver.worker.ts), so the page can show progress and stop at
//! a target exploitability.

use std::sync::Mutex;

use wasm_bindgen::prelude::*;

use crate::api::Session;
use crate::cards::parse_board;

/// Shared by every thread: in the threaded build a panic usually happens on
/// a pool thread, and the solver worker is the one that reads it. (If the
/// panicking pool thread traps while the solver worker waits in a rayon
/// join, the worker can't read it at all; the page's watchdog in
/// solver-client.ts replaces a worker that goes silent.)
static LAST_PANIC: Mutex<String> = Mutex::new(String::new());

/// Keep the panic message: a panic in WASM aborts with a bare "unreachable".
#[wasm_bindgen(start)]
pub fn start() {
    std::panic::set_hook(Box::new(|info| {
        if let Ok(mut p) = LAST_PANIC.lock() {
            *p = info.to_string();
        }
    }));
}

/// The message of the last Rust panic, or "" if none.
#[wasm_bindgen]
pub fn last_panic() -> String {
    LAST_PANIC.lock().map(|p| p.clone()).unwrap_or_default()
}

#[wasm_bindgen]
pub struct WasmSolver {
    session: Session,
}

#[wasm_bindgen]
impl WasmSolver {
    /// `spec` uses the CLI's JSON schema (see main.rs).
    #[wasm_bindgen(constructor)]
    pub fn new(spec: &str) -> Result<WasmSolver, JsValue> {
        Session::new(spec).map(|session| WasmSolver { session }).map_err(|e| JsValue::from_str(&e))
    }

    /// Run up to `n` iterations; returns the exploitability reports taken
    /// meanwhile as a JSON array.
    pub fn step(&mut self, n: u32) -> String {
        serde_json::to_string(&self.session.step(n)).expect("serialize reports")
    }

    pub fn done(&self) -> bool {
        self.session.done()
    }

    /// Stop early: measures exploitability for the current iterate so the
    /// output reports it. `output()` is then the solution so far.
    pub fn finish(&mut self) {
        self.session.finish();
    }

    pub fn iterations(&self) -> u32 {
        self.session.solver.iterations
    }

    /// The root decision's strategy so far (see `Session::preview_json`):
    /// cheap enough to call between steps.
    pub fn preview(&self) -> String {
        self.session.preview_json()
    }

    /// The solution, in the CLI's output schema.
    pub fn output(&self) -> String {
        self.session.output_json(0.0)
    }
}

/// Bytes of regret/strategy storage a solve of `spec` would need (see api.rs).
#[wasm_bindgen]
pub fn estimate_bytes(spec: &str) -> Result<f64, JsValue> {
    crate::api::estimate_bytes(spec).map_err(|e| JsValue::from_str(&e))
}

#[derive(serde::Deserialize)]
struct EquitySpec {
    board: String,
    oop: Vec<f64>,
    ip: Vec<f64>,
}

/// Range-vs-range equity per hand (see equity.rs). `spec` is
/// {board, oop: [1326], ip: [1326]}; returns {hands: [[combo]..], equity: [[eq]..]}.
#[wasm_bindgen]
pub fn range_equity(spec: &str) -> Result<String, JsValue> {
    let s: EquitySpec = serde_json::from_str(spec).map_err(|e| JsValue::from_str(&format!("bad spec: {e}")))?;
    if s.oop.len() != 1326 || s.ip.len() != 1326 {
        return Err(JsValue::from_str("oop and ip must each have 1326 weights"));
    }
    let board = parse_board(&s.board).map_err(|e| JsValue::from_str(&e))?;
    let r = crate::equity::range_equity(&board, [&s.oop, &s.ip]).map_err(|e| JsValue::from_str(&e))?;
    let round = |v: &Vec<f64>| -> Vec<f64> { v.iter().map(|x| (x * 1e4).round() / 1e4).collect() };
    Ok(serde_json::json!({ "hands": r.hands, "equity": [round(&r.equity[0]), round(&r.equity[1])] }).to_string())
}
// ---------- threads (wasm-threads feature) ----------
//
// rayon's global pool, with each pool thread hosted by a Web Worker that
// instantiates this same module on the shared memory. Order matters, since
// rayon's build_global waits for every thread to start:
//   1. prepare_pool(n)                       (solver worker)
//   2. n workers each call run_pool_thread() (blocks for the pool's life)
//   3. build_pool()                          (solver worker)
// The JS side is src/lib/gto/solver.worker.ts + solver-thread.worker.ts.

#[cfg(feature = "parallel")]
mod pool {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::sync::Mutex;

    use wasm_bindgen::prelude::*;

    // Separate locks: waiting pool threads hold RX, build_pool needs TX.
    static TX: Mutex<Option<(Sender<rayon::ThreadBuilder>, usize)>> = Mutex::new(None);
    static RX: Mutex<Option<Receiver<rayon::ThreadBuilder>>> = Mutex::new(None);

    static BUILT: AtomicBool = AtomicBool::new(false);

    /// Returns false (and does nothing) if a pool was already prepared or
    /// `n` is 0; then start no workers.
    #[wasm_bindgen]
    pub fn prepare_pool(n: usize) -> bool {
        if n == 0 || BUILT.swap(true, Ordering::SeqCst) {
            return false;
        }
        let (tx, rx) = channel();
        *TX.lock().unwrap() = Some((tx, n));
        *RX.lock().unwrap() = Some(rx);
        true
    }

    /// Start rayon's global pool on the workers already in run_pool_thread.
    /// Returns false if a global pool already existed.
    #[wasm_bindgen]
    pub fn build_pool() -> bool {
        let Some((tx, n)) = TX.lock().unwrap().take() else {
            return false;
        };
        rayon::ThreadPoolBuilder::new()
            .num_threads(n)
            .spawn_handler(move |t| tx.send(t).map_err(|e| std::io::Error::other(e.to_string())))
            .build_global()
            .is_ok()
    }

    /// Body of one pool thread: waits for its rayon thread, then runs it for
    /// the pool's life.
    #[wasm_bindgen]
    pub fn run_pool_thread() {
        let t = {
            let rx = RX.lock().unwrap();
            // Holding the lock while waiting is fine: build_pool sends every
            // thread before it waits, and each receive is immediate after that.
            rx.as_ref().and_then(|r| r.recv().ok())
        };
        // No builder: the pool was never built (or failed); just return.
        if let Some(t) = t {
            t.run();
        }
    }
}
