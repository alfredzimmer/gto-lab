# Roadmap

_Written 2026-11-30. Update the status column as phases land._

## Why the direction changes

The shipped strategy is one Deep CFR network over all of heads-up 100bb NLHE.
Per `solver/VERIFICATION.md`, its exploitability has plateaued at about
**+0.67 bb/hand (LBR, 5 seeds)** and does not improve with more training. The
cause is the network's function-approximation error. It also gives users only
two positions (SB/BB) to study.

New design, the same one commercial study tools use:

1. **Preflop:** solve ranges for every 6-max position.
2. **Postflop:** solve each spot (position pair × pot type × flop) as its own
   small game with **exact tabular CFR**. Every spot then gets an exact
   exploitability number instead of a noisy LBR lower bound.

A small, fixed bet tree is what makes step 2 tractable. Extra bet sizes have
added complexity without helping users study.

## Status

| Phase | What | Estimate | Status |
|---|---|---|---|
| 0 | Remove MCP server, `/agents` page, rate limiting | ½ day | done |
| 1 | Freeze a small bet tree as config | 1–2 days | done (`solver/poker_solver/postflop/bet_tree.json`) |
| 2 | Tabular postflop subgame solver (DCFR + exact BR) | 1–2 weeks | river + turn done in numpy; flop needs Rust (see below) |
| 3 | 6-max preflop solve per position | 1–2 weeks | not started |
| 4 | Precomputed spot library | 1 week + compute | not started |
| 5 | Spot picker in trainer / range explorer | 1 week | not started |

Order: 0 → (1 + 2) → 3 → 4 → 5. Phase 2 is the foundation. If it can't reach
the targets below, the position library isn't feasible, and we want to know
that before building Phases 3–5.

## Phase 0: Remove MCP

Delete `mcp/`, `src/app/api/[transport]/`, the `/agents` page,
`src/lib/ratelimit.ts`, `scripts/check-mcp.mjs` and `.mcp.json`. Remove the
`mcp-handler`, `@upstash/*`, `zod`, `@modelcontextprotocol/sdk` and `tsx`
dependencies, the nav link and the README section.

## Phase 1: Bet tree

| Street | Bets | Raises |
|---|---|---|
| Flop | 33%, 75% | one size (3×) or all-in |
| Turn | 66% | one size (3×) or all-in |
| River | 75%, all-in | one size (3×) or all-in |

- At most 2 raises per street.
- The tree lives in one config file shared by the solver and the frontend.
  Changing sizes must not require code changes.
- A size can be added only if it gives a measurable drop in EV loss or
  exploitability.

## Phase 2: Tabular postflop solver

- **Algorithm:** Discounted CFR (DCFR), with all hand combos processed
  together in numpy arrays (per-combo reach probabilities, not sampled
  traversals).
- **Exact best response:** report every spot's exploitability as a % of the
  pot.
- **Validation:** the existing Kuhn, Leduc and micro-Hold'em exact-equilibrium
  tests in `solver/tests/`.
- **Bootstrap input:** use the current model's heads-up preflop ranges for
  SB-vs-BB spots, so Phase 2 can be tested before Phase 3 exists.
- **Targets:**
  - under 0.5% pot exploitability;
  - a flop solve (with turn and river) in minutes on a laptop.
- **If numpy is too slow:** port the inner loop to Rust.
- **Licence:** don't vendor the AGPL `postflop-solver`, because this repo is
  MIT.

### Phase 2 status (2026-11-30)

Reference implementation in numpy: `solver/poker_solver/postflop/`,
tests in `solver/tests/test_postflop.py`, CLI `solver/scripts/solve_spot.py`.

Validation:
- Card-removal terminal maths matches a brute-force O(H²) sum.
- A polarized river toy converges to its closed-form equilibrium (bluff 1/3
  of the betting range, call 1/2, OOP EV +2.5 bb).

Measured with narrow test ranges (~150 combos per player):

| Spot | Tree (decision nodes) | Result |
|---|---|---|
| River | 12 | 0.010% pot after 500 iterations, 0.4 s |
| Turn | 1,738 | 0.117% pot after 200 iterations, 27 s |
| Flop (tree only) | 1,196,014 | ~690× the turn; ~90 s/iteration and ~46 GB with full ranges in numpy |

Conclusion: river and turn meet the targets already. The flop does not and
cannot in numpy. Next step: port the same algorithm to Rust (float32,
suit isomorphism for chance nodes, multithreaded over chance children),
using the numpy version and its tests as the reference.

## Phase 3: 6-max preflop

- Positions: UTG, HJ, CO, BTN, SB, BB. Hands: the 169 starting-hand classes.
- Tree: open 2.5x; 3-bet at one size per position (in or out of position);
  4-bet or jam; fold.
- Postflop value: equity adjusted for how much of it each hand realizes, with
  the adjustment fitted from Phase 2 results.
- Caveat: with 3+ players, CFR has no Nash guarantee. In practice it converges
  well enough (MonkerSolver works the same way). Document this in
  `VERIFICATION.md`.

## Phase 4: Spot library

- Coverage: position pairs × {single-raised pot, 3-bet pot} × about 100
  representative flops. Similar flops share one solution, so this covers all
  flops.
- Precompute offline and store compressed static files.
- Storage: full turn and river strategies for every flop take too much space.
  Two options:
  - store flop and turn strategies, and solve the river on demand in a WASM
    build of the Phase 2 solver, or
  - store only the common runouts.

## Phase 5: Product

- Spot picker (positions, pot type, flop) in `/trainer` and `/ranges`.
- Grade decisions by EV loss against the tabular solution, reusing the
  existing EV-loss grading.
- Keep the Deep CFR network only as the `/play` opponent bot, or retire it.
