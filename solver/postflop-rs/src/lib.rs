//! Range-vs-range postflop solver. Builds natively (CLI in main.rs, preflop
//! equity tool in bin/equity169.rs) and for the browser (wasm.rs).

pub mod api;
pub mod cards;
pub mod equity;
pub mod iso;
pub mod range;
pub mod solver;
pub mod store;
pub mod tree;

#[cfg(feature = "wasm")]
pub mod wasm;
