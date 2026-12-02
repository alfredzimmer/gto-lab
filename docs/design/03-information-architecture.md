# 3. Information Architecture

> Round 2 (`08-redesign-terminal.md`) merged the Preflop and Flop tabs into one
> continuous `/study` line. Practice and Play were later removed (2026-11-30).
> The nav is now Study only: the `[ HU model ]` explorer (`/ranges`) was removed on 2026-12-02.

## Top navigation (task-first)

| Item | Route | Contents |
|---|---|---|
| **Study** | `/preflop`, `/postflop` | 6-max solutions. Sub-tabs: Preflop · Flop. |
| **Practice** | `/trainer` | Graded drills (heads-up model today). |
| **Play** | `/play` | Continuous heads-up play vs the bot. |
| **HU Model** | `/ranges` | Explorer for the older heads-up Deep CFR model, kept for reference and visually de-emphasised. |

The logo links home (`/`).

## Study page layout (both sub-tabs)

```
┌ Study tabs: [Preflop] [Flop] ─────────────────────────────── Back · Reset ┐
│ Spot bar: format · spot picker · pot · stack · accuracy / line freq       │
├───────────────────────────────────────────────────────────────────────────┤
│ Action strip: [UTG Fold] [HJ Fold] … [BB ▸ options with %]                │
│ (Flop: [Flop K♥7♦2♣] [BB Check] [BTN ▸ options])                          │
├───────────────────────────────────────────────┬───────────────────────────┤
│ Strategy grid 13×13                           │ Strategy panel            │
│ (fill height = share in range,                │  action · freq · combos   │
│  colour split = action mix)                   │ Hand detail (hover/pin)   │
│                                               │  mix + every combo        │
├───────────────────────────────────────────────┴───────────────────────────┤
│ Notices (rare line · untrained · end of line · not solved yet)            │
│ Footnote: how it was solved, bet tree                                     │
└───────────────────────────────────────────────────────────────────────────┘
```

## Flow

1. **Preflop.** Start from any opener ("BTN RFI") and walk the line.
2. **Reaching the flop.** When a line reaches the flop, a "Study the flop →"
   link opens the Flop tab on that spot.
3. **No solve yet.** If that spot has no solved flop, the Flop tab says so
   and offers the spots that do.
4. **Flop.** Pick a flop (card chips) and walk the flop action.
5. **End of the flop.** When the flop action closes, a notice says turn and
   river aren't solved yet.

## States per view

- Loading.
- Data unavailable.
- Decision (grid shown).
- Untrained line (no grid, explanation shown).
- Rare line (grid shown with a warning).
- End states: fold-out, all-in, flop closed.
