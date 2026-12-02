# GTO Lab

Learn No-Limit Hold'em from an actual solver.

The site at [gto-thingy.vercel.app](https://gto-thingy.vercel.app):

- **Study** (`/study`): solved 6-max 100bb cash, as one continuous line from the first open
  to the river.
  - Preflop ranges for every position and line (open, 3-bet, squeeze, 4-bet, jam).
  - Every heads-up pot that preflop reaches: 85 of them, covering all 15 position pairs
    as single-raised, 3-bet and 4-bet pots. Walk the line or jump there with the spot picker.
  - Any flop in any of those pots. Precomputed flops load instantly. Every other flop is
    solved in your browser by the solver compiled to multithreaded WebAssembly, usually
    in 1–3 minutes. Turns and rivers are re-solved the same way once you deal the card.
    Each solution shows its exact exploitability.
  - A few pots the preflop solution almost never reaches (cold calls; see
    `src/lib/gto/practical.ts`) use a labelled typical range instead.

The solver is a study-tool design: per-position 6-max preflop ranges over the 169 hand
classes, plus exact tabular CFR on each postflop spot with a small, fixed bet tree.
[`ROADMAP.md`](ROADMAP.md) has the status and what's next. (An earlier heads-up model
trained with Deep CFR and served through ONNX was retired on 2026-12-02; it's in the git
history before that date.)

## Architecture

```mermaid
flowchart LR
  subgraph build["«node» Build machine (offline)"]
    direction TB
    pre["«component»<br/>Preflop solver<br/>poker_solver/preflop"]
    exporter["«script»<br/>Preflop exporter<br/>export_preflop_web.py"]
    builder["«script»<br/>Library builder<br/>build_postflop_library.py"]
    refsol["«component»<br/>NumPy reference solver<br/>poker_solver/postflop"]
    rs["«component»<br/>postflop-rs (Rust)<br/>DCFR · exact best response"]
    wasmbuild["«script»<br/>WASM build<br/>scripts/build-wasm.mjs"]
  end

  subgraph files["«artifacts» public/ (committed)"]
    direction TB
    pjson[("preflop-6max.json<br/>85 pots, both ranges")]
    flopdata[("data/postflop/<br/>101 BTN vs BB flops")]
    wasmfiles[("wasm/<br/>single-thread + threaded")]
  end

  subgraph browser["«node» Browser: Next.js app"]
    direction TB
    study["«component»<br/>Study page<br/>/study · StudyApp.tsx"]
    pmodel["«module»<br/>Preflop model<br/>preflop.ts · practical.ts"]
    flib["«module»<br/>Flop library<br/>postflop.ts · flops.ts"]
    specs["«module»<br/>Solve specs<br/>streets.ts · trees.ts"]
    client["«component»<br/>Solver client<br/>solver-client.ts"]
    worker["«Web Worker»<br/>Solve worker<br/>solver.worker.ts"]
    pool["«Web Worker» ×N<br/>Pool threads<br/>solver-thread.worker.ts"]
  end

  pre -->|solution| exporter
  pre -->|ranges per pot| builder
  rs -->|equity_169.json| pre
  builder -->|runs native CLI| rs
  refsol <-.->|parity tests| rs
  rs -->|cargo + wasm-bindgen| wasmbuild

  exporter -->|writes| pjson
  builder -->|writes| flopdata
  wasmbuild -->|emits| wasmfiles

  study -->|walk preflop line| pmodel
  study -->|solved flop| flib
  study -->|any other flop / street| specs
  pjson -->|fetch| pmodel
  flopdata -->|fetch on demand| flib
  specs -->|SolveSpec + bet trees| client
  client -->|solve · finish · cancel| worker
  worker -->|progress, result| client
  wasmfiles -->|instantiate| worker
  worker -->|spawns; shared wasm memory| pool

  classDef rust stroke:#0f7a63,stroke-width:2px
  class rs,wasmbuild,wasmfiles,worker,pool rust
```

The green-outlined components are one Rust crate. Offline, it solves the flop library
and builds the preflop equity table. In the browser it runs as WebAssembly on a pool of Web
Workers that share one memory. The threaded build needs the COOP/COEP headers set in
`next.config.ts`; without them it runs on one thread, about 5× slower. Library flops, and
suit relabellings of them, load from `public/data/` without running the solver.

## Getting started

```bash
pnpm install
pnpm dev
```

Everything the app needs is committed: the preflop solution and flop library
(`public/data/`) and the WebAssembly solver (`public/wasm/`). No Rust or Python is needed
to run it.

## What's in `solver/`

| Path | What it is |
|---|---|
| `poker_solver/postflop/` | Range-vs-range postflop solver: Discounted CFR with exact best response. Bet tree in `bet_tree.json`. numpy reference implementation. |
| `postflop-rs/` | Native Rust port of the postflop solver (same algorithm, parity-tested). Needed for flop-sized trees. Also builds `equity169`, the preflop equity table tool. |
| `poker_solver/preflop/` | 6-max preflop solver over the 169 hand classes. Exports ranges for every heads-up postflop spot (`preflop_6max.json`). |
| `poker_solver/cfr/`, `games/` | Tabular CFR and exact exploitability, checked against the known Kuhn and Leduc equilibria; `games/hand_eval.py` is the 7-card evaluator the postflop solver uses. |

How each piece is validated, with measured numbers: [`solver/VERIFICATION.md`](solver/VERIFICATION.md).

### Setup

```bash
cd solver
python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
cargo build --release --manifest-path postflop-rs/Cargo.toml   # native solver
```

### Solve a postflop spot

```bash
# numpy reference: fine for river and turn spots
.venv/bin/python scripts/solve_spot.py --board Kh9d5c2s --pot 10 --stack 45 \
    --oop "22+, ATs+, KQo" --ip "66+, AJs+, AQo+" --iters 300
```

For flops, use the native solver from Python:

```python
from poker_solver.postflop import native
from poker_solver.postflop.cards import parse_range

result = native.solve("Kh9d5c", (parse_range("22+, A2s+"), parse_range("55+, ATs+")),
                      pot=6, stack=97, iterations=300, target_pct_pot=0.5)
```

### Rebuild the in-browser solver (WASM)

```bash
rustup target add wasm32-unknown-unknown
rustup toolchain install nightly --component rust-src --target wasm32-unknown-unknown
pnpm build:wasm   # also needs wasm-bindgen-cli matching Cargo.lock
```

This builds two variants: `postflop_rs` (single-threaded) and `postflop_rs_mt`
(rayon on Web Workers over shared memory; needs nightly for `build-std` with atomics).
Glue goes to `src/lib/gto/wasm/` and the `.wasm` files to `public/wasm/`. All are
committed, so the web build doesn't need Rust. The threaded build needs a cross-origin
isolated page: `next.config.ts` sends COOP/COEP headers on every route. Without them the
worker falls back to the single-threaded build.

### Build the flop library for `/study`

```bash
.venv/bin/python scripts/build_postflop_library.py --spots BTN-r2.5_BB-c \
    --flops Kh7d2c Ah9s4d --iters 150   # ~8 min per flop on a 10-core laptop
.venv/bin/python scripts/build_postflop_library.py --spots BTN-r2.5_BB-c \
    --subset 95 --iters 150             # the 95-flop representative subset (~13 h)
```

- **Representative subset:** `scripts/flop_subset.py` builds `public/data/postflop/flops.json`.
  It lists all 1,755 suit-canonical flops with their frequencies and texture features, plus a
  95-flop subset chosen by frequency-weighted k-medoids over those features.
- **Any flop in the app:**
  - a flop that is a suit relabelling of a solved one is shown exactly, in the user's suits;
  - any other flop is solved in the browser.
- **Many machines:** split one batch with `--shard i/N`. Run `--shard 0/N` … `--shard N-1/N`
  on N machines, then copy every `public/data/postflop/<spot>/` back to one place. The index
  rebuilds itself on the next run. Each machine needs about 12 GB RAM, 10+ cores and Rust
  (`cargo build --release --manifest-path postflop-rs/Cargo.toml`).

### Solve 6-max preflop and export spots

```bash
.venv/bin/python scripts/solve_preflop.py --iters 2000 \
    --out poker_solver/preflop/preflop_6max.json
```

To update the study data after a preflop re-solve:
`.venv/bin/python scripts/export_preflop_web.py` (writes `public/data/preflop-6max.json`).

Each exported spot (for example `BTN-r2.5_BB-c`, a single-raised pot from a button open and big blind call)
carries both ranges, the pot and the stack. `poker_solver.preflop.classes.to_combos` turns
a range into the 1326 combo weights the postflop solver takes.

## Testing

- App: `pnpm test` (unit tests, including the WASM solver), `pnpm lint`, `pnpm typecheck`.
- End to end: `pnpm build && pnpm test:e2e` runs the study page in a real browser
  (Playwright; `PW_CHROME=1` uses your installed Chrome).
- Solver: `cd solver && .venv/bin/python -m pytest tests/`. The native parity tests are
  skipped unless `postflop-rs` has been built. They refuse a binary older than its sources,
  so re-run `cargo build --release` after editing or switching branches.
- CI (`.github/workflows/test.yml`) builds the native solver and runs all of the above.

## License

MIT
