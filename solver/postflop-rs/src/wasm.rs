//! Browser binding: a stepping solver driven from a Web Worker
//! (src/lib/gto/solver.worker.ts), so the page can show progress and stop at
//! a target exploitability.

use wasm_bindgen::prelude::*;

use crate::api::Session;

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
