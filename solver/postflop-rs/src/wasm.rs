//! Browser binding: a stepping solver driven from a Web Worker
//! (src/lib/gto/solver.worker.ts), so the page can show progress and stop at
//! a target exploitability.

use std::cell::RefCell;

use wasm_bindgen::prelude::*;

use crate::api::Session;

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
