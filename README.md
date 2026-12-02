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
- **HU model** explorer (`/ranges`): the older heads-up 100bb strategy learned by Deep CFR
  (Brown et al. 2019), running in your browser via ONNX.

The UI follows a written design process. [`docs/design/`](docs/design/) holds the
requirements, brief, information architecture, tokens, tasks and design reviews.
Round 2 (`08-redesign-terminal.md`) moved to a terminal style modelled on Hyperliquid
and papertrade.

The solver is moving to a study-tool design: per-position 6-max preflop ranges, plus
exact tabular CFR on each postflop spot with a small, fixed bet tree. Phases 0–3 of
[`ROADMAP.md`](ROADMAP.md) are built (bet tree, postflop solver, native port, preflop solver),
and the browser now solves any flop in any heads-up pot.

## Getting started

```bash
pnpm install
pnpm dev
```

The app loads the committed model at `public/models/holdem_strategy.onnx`.

## What's in `solver/`

| Path | What it is |
|---|---|
| `poker_solver/postflop/` | Range-vs-range postflop solver: Discounted CFR with exact best response. Bet tree in `bet_tree.json`. numpy reference implementation. |
| `postflop-rs/` | Native Rust port of the postflop solver (same algorithm, parity-tested). Needed for flop-sized trees. Also builds `equity169`, the preflop equity table tool. |
| `poker_solver/preflop/` | 6-max preflop solver over the 169 hand classes. Exports ranges for every heads-up postflop spot (`preflop_6max.json`). |
| `poker_solver/cfr/`, `games/`, `eval/` | Deep CFR, tabular CFR and exploitability for the shipped heads-up model, with Kuhn, Leduc and micro-Hold'em validation games. |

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
  - any other flop shows the nearest solved texture, labelled as an approximation.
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

### Retrain the shipped heads-up model

```bash
.venv/bin/python scripts/train_holdem.py --out runs/holdem_vN
.venv/bin/python scripts/lbr_eval.py runs/holdem_vN/checkpoint.pt
.venv/bin/python scripts/export_onnx.py runs/holdem_vN/checkpoint.pt \
    --out ../public/models/holdem_strategy.onnx
```

That model's abstraction is heads-up 100bb over 4 streets, with bets of ½-pot, pot, 2× pot and all-in and
at most 3 bets or raises per street. The TypeScript engine and feature encoder in `src/lib/gto/` are
parity-tested against the Python training engine, using `src/lib/gto/parity-vectors*.json`.

## Testing

- App: `pnpm test` (includes the TS/Python parity suite) and `pnpm run check:onnx`.
- Solver: `cd solver && .venv/bin/python -m pytest tests/`. The native parity tests are
  skipped unless `postflop-rs` has been built. They refuse a binary older than its sources,
  so re-run `cargo build --release` after editing or switching branches.
- CI (`.github/workflows/test.yml`) builds the native solver and runs both suites.

## License

MIT
