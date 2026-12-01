# 7. Design Review

_2026-11-30. Screenshots of every page in Chrome at 1468×812 desktop width,
checked against the brief (02) and tokens (04)._

## Findings and fixes

| # | Page | Finding | Fix |
|---|---|---|---|
| 1 | Study | The grid overflowed the viewport, so the strategy panel and grid couldn't be read together. This broke brief principle 1. | Grid width is capped at `100vh − reserve`. The reserve is set per page: 300 px for preflop, 400 px for flop, which has the extra flop-picker row. |
| 2 | Study | Action names were drawn in action colours. `raise-pot` is 3.7:1 as text on panels. | Names are `ink` text with a coloured swatch, so colour is never the only signal. |
| 3 | Flop | The strip dropped bet sizes as % of pot ("Bet 1.82"). Regs read sizes as a share of pot first. | The strip shows "Bet 1.82 (33%)". The legend says "Bet 33%". |
| 4 | Flop | The flop picker was an unlabelled chip next to the board card. | Labelled "Solved flops". Each button has an aria-label with its accuracy. |
| 5 | Home | The page still said "Heads-up Poker in Your Browser" above a heads-up model grid, which contradicts the study-first IA. | New home: what the product is, two entry points (Preflop, Flop), and Practice/Play as secondary. The heads-up hero grid, its data and its generator were removed. |
| 6 | Nav | The nav was model- and tool-named ("Preflop / Postflop / HU / Trainer / Play"), and "HU Ranges" wrapped onto two lines. | Task-first nav: Study / Practice / Play. The old model sits behind a quiet "HU model" link. |
| 7 | All | Light and dark styles were mixed, and the OS setting decided the theme. | Dark only: `html.dark` plus `@custom-variant dark`. Body and scrollbars use tokens. |
| 8 | Lint (a11y) | `role="list"` and `role="group"` sat on divs, and `role="listitem"` sat on a button. | The strip is a real `<ol>` of `<li>`s. Redundant group roles were dropped; each button carries its own label. |

## Checked and fine

- **Practice and Play** inherit the dark theme cleanly; their layouts are
  unchanged, as the brief scoped.
- **Study states:**
  - preflop decision, rare line, untrained line, to-the-flop handoff;
  - flop decision, with the hover combo list showing each combo's suits;
  - flop action closed.
- **Solver output looks plausible:**
  - K♥7♦2♣, BTN vs BB single-raised pot: BB checks 100%, and BTN bets
    small (33%) 98%, the well-known range-bet result;
  - solution accuracy is 0.43% of pot.

## Not verified in this pass

- **Phone-width screenshots.** The browser window wouldn't resize to
  390 px in this session. The layout stacks below `lg` (grid, then panel),
  and the action strip scrolls horizontally. The earlier 400 px check of
  `/preflop` (before this redesign) passed.
- **Lighthouse scores.** Not run.

## Known, accepted

- White grid labels on mid-tone action fills are about 3.4–3.6:1. They are
  bold and have a dark text shadow. Each cell's exact mix is also shown as
  text in the side panel.
