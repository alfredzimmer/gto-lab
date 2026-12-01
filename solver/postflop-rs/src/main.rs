//! postflop-rs: solve one postflop spot.
//!
//!   postflop-rs <spec.json> [out.json]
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

use postflop_rs::{cards, solver, tree};

use serde::{Deserialize, Serialize};
use std::time::Instant;

use tree::{BetTree, Builder, Node};

#[derive(Deserialize)]
struct Spec {
    board: String,
    pot: f64,
    stack: f64,
    oop: Vec<f64>,
    ip: Vec<f64>,
    bet_tree: BetTree,
    iterations: u32,
    #[serde(default = "default_every")]
    report_every: u32,
    target_pct_pot: Option<f64>,
}

fn default_every() -> u32 {
    25
}

#[derive(Serialize)]
struct Report {
    iteration: u32,
    seconds: f64,
    bb: f64,
    pct_pot: f64,
}

#[derive(Serialize)]
struct NodeOut {
    path: String,
    player: usize,
    actions: Vec<String>,
    /// strategy[action][hand], hands as listed in `hands[player]`
    strategy: Vec<Vec<f32>>,
}

#[derive(Serialize)]
struct Output {
    iterations: u32,
    seconds: f64,
    exploitability: Vec<Report>,
    br: [f64; 2],
    ev: [f64; 2],
    hands: [Vec<u16>; 2],
    nodes: Vec<NodeOut>,
    tree: TreeStats,
}

#[derive(Serialize, Default)]
struct TreeStats {
    decision: usize,
    chance: usize,
    terminal: usize,
}

fn count(node: &Node, s: &mut TreeStats) {
    match node {
        Node::Terminal { .. } => s.terminal += 1,
        Node::Chance { children, .. } => {
            s.chance += 1;
            for (_, c) in children {
                count(c, s);
            }
        }
        Node::Decision { children, .. } => {
            s.decision += 1;
            for c in children {
                count(c, s);
            }
        }
    }
}

fn collect(node: &Node, solver: &solver::Solver, out: &mut Vec<NodeOut>) {
    if let Node::Decision { player, actions, children, strat, path, .. } = node {
        let h = solver.hands[*player].len();
        let sigma = solver::Solver::average_strategy(strat, actions.len(), h);
        out.push(NodeOut {
            path: path.clone(),
            player: *player,
            actions: actions.clone(),
            strategy: (0..actions.len()).map(|k| sigma[k * h..(k + 1) * h].to_vec()).collect(),
        });
        for c in children {
            collect(c, solver, out); // stops at chance nodes: starting street only
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: postflop-rs <spec.json> [out.json]");
        std::process::exit(2);
    }
    let spec: Spec = serde_json::from_str(&std::fs::read_to_string(&args[1]).expect("read spec")).unwrap_or_else(|e| {
        eprintln!("bad spec: {e}");
        std::process::exit(2);
    });
    let board = cards::parse_board(&spec.board).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2);
    });
    let fail = |msg: String| -> ! {
        eprintln!("{msg}");
        std::process::exit(2);
    };
    if spec.oop.len() != 1326 || spec.ip.len() != 1326 {
        fail("oop and ip must each have 1326 weights".into());
    }
    if spec.iterations == 0 || spec.report_every == 0 {
        fail("iterations and report_every must be at least 1".into());
    }
    for (len, street) in [(3, "flop"), (4, "turn"), (5, "river")] {
        if board.len() <= len && !spec.bet_tree.streets.contains_key(street) {
            fail(format!("bet_tree has no \"{street}\" entry, which this board reaches"));
        }
    }

    let t0 = Instant::now();
    let root = Builder { pot: spec.pot, stack: spec.stack, bt: &spec.bet_tree, start_len: board.len() }.build(&board);
    let mut stats = TreeStats::default();
    count(&root, &mut stats);
    let mut solver = solver::Solver::new(&board, [&spec.oop, &spec.ip], spec.pot, root).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2);
    });
    eprintln!(
        "hands {}/{}; tree {} decision, {} chance, {} terminal; setup {:.1}s",
        solver.hands[0].len(),
        solver.hands[1].len(),
        stats.decision,
        stats.chance,
        stats.terminal,
        t0.elapsed().as_secs_f64()
    );

    let start = Instant::now();
    let mut trace = Vec::new();
    let mut br = [0f64; 2];
    for t in 1..=spec.iterations {
        solver.iterate();
        if t % spec.report_every == 0 || t == spec.iterations {
            let (b, bb, pct) = solver.exploitability();
            br = b;
            let secs = start.elapsed().as_secs_f64();
            eprintln!("iter {t:5}  {secs:8.1}s  exploitability {bb:.4} bb = {pct:.3}% pot");
            trace.push(Report { iteration: t, seconds: secs, bb, pct_pot: pct });
            if spec.target_pct_pot.is_some_and(|x| pct <= x) {
                break;
            }
        }
    }

    let mut nodes = Vec::new();
    collect(&solver.root, &solver, &mut nodes);
    let out = Output {
        iterations: solver.iterations,
        seconds: start.elapsed().as_secs_f64(),
        exploitability: trace,
        br,
        ev: solver.ev(),
        hands: [solver.hands[0].combo.clone(), solver.hands[1].combo.clone()],
        nodes,
        tree: stats,
    };
    let json = serde_json::to_string(&out).unwrap();
    match args.get(2) {
        Some(path) => std::fs::write(path, json).expect("write output"),
        None => println!("{json}"),
    }
}
