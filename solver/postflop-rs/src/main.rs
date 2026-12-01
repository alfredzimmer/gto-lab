//! postflop-rs: solve one postflop spot.
//!
//!   postflop-rs <spec.json> [out.json] [--resume state.bin] [--save state.bin]
//!
//! --resume continues from a checkpoint of the same game (iterations count
//! on from the saved number); --save writes one when the run ends.
//!
//! spec.json: {"board": "Kh9d5c", "pot": 6, "stack": 97,
//!             "oop": [1326 weights], "ip": [1326 weights],
//!             "bet_tree": {...same schema as bet_tree.json...},
//!             "iterations": 300, "report_every": 25, "target_pct_pot": 0.3}
//!
//! Writes JSON with the exploitability trace, EVs, and the average strategy
//! at every decision node of the starting street. Progress goes to stderr.

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

use postflop_rs::api::Session;
use std::time::Instant;

fn main() {
    let mut args: Vec<String> = Vec::new();
    let (mut save, mut resume) = (None, None);
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--save" => save = it.next(),
            "--resume" => resume = it.next(),
            _ => args.push(a),
        }
    }
    if args.is_empty() {
        eprintln!("usage: postflop-rs <spec.json> [out.json] [--resume state.bin] [--save state.bin]");
        std::process::exit(2);
    }
    let spec = std::fs::read_to_string(&args[0]).expect("read spec");

    let t0 = Instant::now();
    let mut session = Session::new(&spec).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2);
    });
    if let Some(path) = &resume {
        let bytes = std::fs::read(path).expect("read checkpoint");
        session.load_checkpoint(&bytes).unwrap_or_else(|e| {
            eprintln!("{e}");
            std::process::exit(2);
        });
        eprintln!("resumed at iteration {}", session.solver.iterations);
    }
    let s = session.stats;
    eprintln!(
        "hands {}/{}; tree {} decision, {} chance, {} terminal; storage {:.2} GB; setup {:.1}s",
        session.solver.hands[0].len(),
        session.solver.hands[1].len(),
        s.decision,
        s.chance,
        s.terminal,
        s.storage_bytes as f64 / 1e9,
        t0.elapsed().as_secs_f64()
    );

    let start = Instant::now();
    while !session.done() {
        for r in session.step(1) {
            let secs = start.elapsed().as_secs_f64();
            eprintln!(
                "iter {:5}  {secs:8.1}s  exploitability {:.4} bb = {:.3}% pot",
                r.iteration, r.bb, r.pct_pot
            );
            if let Some(last) = session.trace.last_mut() {
                last.seconds = secs;
            }
        }
    }

    let json = session.output_json(start.elapsed().as_secs_f64());
    if let Some(path) = &save {
        std::fs::write(path, session.checkpoint()).expect("write checkpoint");
    }
    match args.get(1) {
        Some(path) => std::fs::write(path, json).expect("write output"),
        None => println!("{json}"),
    }
}
