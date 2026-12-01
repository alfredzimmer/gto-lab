//! postflop-rs: solve one postflop spot.
//!
//!   postflop-rs <spec.json> [out.json] [--resume state.bin] [--save state.bin]
//!
//! --resume continues from a checkpoint of the same game (iterations count
//! on from the saved number); --save writes one at every exploitability
//! report and at the end (to a temp file, then renamed), so a killed run
//! loses at most `report_every` iterations.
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
    let usage = "usage: postflop-rs <spec.json> [out.json] [--resume state.bin] [--save state.bin]";
    let mut args: Vec<String> = Vec::new();
    let (mut save, mut resume) = (None, None);
    let mut it = std::env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "--save" | "--resume" => {
                let Some(path) = it.next() else {
                    eprintln!("{a} needs a file path\n{usage}");
                    std::process::exit(2);
                };
                if a == "--save" { save = Some(path) } else { resume = Some(path) }
            }
            f if f.starts_with("--") => {
                eprintln!("unknown option {f}\n{usage}");
                std::process::exit(2);
            }
            _ => args.push(a),
        }
    }
    if args.is_empty() || args.len() > 2 {
        eprintln!("{usage}");
        std::process::exit(2);
    }
    let spec = std::fs::read_to_string(&args[0]).expect("read spec");

    let t0 = Instant::now();
    let mut session = Session::new(&spec).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2);
    });
    if let Some(path) = &resume {
        let f = std::fs::File::open(path).unwrap_or_else(|e| {
            eprintln!("open {path}: {e}");
            std::process::exit(2);
        });
        session.read_checkpoint(&mut std::io::BufReader::new(f)).unwrap_or_else(|e| {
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
            if let Some(path) = &save {
                write_checkpoint(&session, path);
            }
        }
    }

    let json = session.output_json(start.elapsed().as_secs_f64());
    if let Some(path) = &save {
        write_checkpoint(&session, path);
    }
    match args.get(1) {
        Some(path) => std::fs::write(path, json).expect("write output"),
        None => println!("{json}"),
    }
}

/// Stream the checkpoint to `path` via a temp file and rename, so a crash
/// mid-write never leaves a truncated checkpoint in place.
fn write_checkpoint(session: &Session, path: &str) {
    let tmp = format!("{path}.tmp");
    let f = std::fs::File::create(&tmp).expect("create checkpoint");
    let mut w = std::io::BufWriter::new(f);
    session.write_checkpoint(&mut w).expect("write checkpoint");
    std::io::Write::flush(&mut w).expect("write checkpoint");
    drop(w);
    std::fs::rename(&tmp, path).expect("move checkpoint into place");
}
