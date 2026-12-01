# 1. Grill Summary

_2026-11-30. Requirements agreed before redesigning the UI._

| Question | Decision |
|---|---|
| Who is it for? | **Serious regs.** They already know GTO concepts. Views are dense and fast, with no tutorial copy next to the numbers. |
| What is the main job? | **Study first.** One Study area runs from preflop to the flop in one continuous flow. Practice (trainer, heads-up play) is secondary. |
| Theme | **Dark only**, tuned for long sessions and colour-coded grids. |
| Device | **Desktop first.** Grid, side panel and action strip sit side by side. On a phone they stack and stay usable. |
| Visual reference | GTO Wizard's study layout: action strip of player cards, strategy grid, side panel. We copy the layout pattern, not their branding. |

## Constraints from the codebase

- Next.js 16, Tailwind v4, Geist fonts.
- Action colours `--gto-*` were already checked for colour-blind safety; keep them.
- **Data available today:**
  - 6-max preflop (`public/data/preflop-6max.json`);
  - flop solutions (`public/data/postflop/`);
  - the heads-up Deep CFR model (`/ranges`, `/trainer`, `/play`).
- Turn and river solutions don't exist yet. The UI must say so plainly, not hide it.
- **Every number shown must be honest:**
  - solution accuracy (exploitability) is shown;
  - spots the solver never trained are not shown as solved play.

## Edge cases the UI must handle

- A line the solver never reaches (untrained node).
- Rare lines and pots.
- A spot with no flop solved yet.
- Hands outside the range.
- Board-blocked combos.
- Flop action closing (no turn data).
- Data failing to load.
