//! Browser binding: a stepping solver driven from a Web Worker
//! (src/lib/gto/solver.worker.ts), so the page can show progress and stop at
//! a target exploitability.

use std::cell::RefCell;

use wasm_bindgen::prelude::*;

use crate::api::Session;
use crate::cards::parse_board;

thread_local! {
    static LAST_PANIC: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Keep the panic message: a panic in WASM aborts with a bare "unreachable".
#[wasm_bindgen(start)]
pub fn start() {
    std::panic::set_hook(Box::new(|info| {
        LAST_PANIC.with(|p| *p.borrow_mut() = info.to_string());
    }));
}

/// The message of the last Rust panic, or "" if none.
#[wasm_bindgen]
pub fn last_panic() -> String {
    LAST_PANIC.with(|p| p.borrow().clone())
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

    pub fn iterations(&self) -> u32 {
        self.session.solver.iterations
    }

    /// The solution, in the CLI's output schema.
    pub fn output(&self) -> String {
        self.session.output_json(0.0)
    }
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
