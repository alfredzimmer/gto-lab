# 2. Design Brief

## Problem

Users can study a 6-max preflop solution and flop solutions, but the app
still feels like the old heads-up demo:
- **Theme:** light and dark styles are mixed.
- **Navigation:** it lists models and tools ("HU Ranges", "Trainer"), not
  tasks.
- **Flow:** preflop and flop are separate pages with no shared frame.

## Goal

A study tool a serious player can work in for an hour. They should:
- pick a spot in one or two clicks;
- read the strategy at a glance;
- drill into a hand, and on the flop into each of its combos;
- move from preflop to the flop without losing context.

## Feel

Dense, calm, precise, like a trading terminal more than a marketing site.

- **Colour:** dark neutral surfaces. Colour is reserved for meaning: the
  action colours, one accent (sky) for focus and selection, and amber for
  warnings.
- **Numbers:** tabular figures, everywhere.
- **Decoration:** none. Hierarchy comes from size, weight and surface
  elevation.

## Principles

1. **The grid is the hero.** It must fit in the viewport next to the
   strategy panel on a 1440×840 screen.
2. **Show the line, always.** The action strip shows every action so far,
   and any of them can be clicked to rewind to that point.
3. **Truth over polish.**
   - Show the solution's accuracy.
   - Flag rare lines.
   - Never show an untrained strategy.
   - Say what isn't solved yet.
4. **Colour is never the only signal.**
   - Every swatch has a label.
   - Action text is light text next to a coloured swatch. Some action
     colours are under 4.5:1 as text on panels.
5. **One component set** across preflop and flop: action strip, strategy
   grid, strategy panel, hand detail.

## Out of scope for this pass

- Redesigning the trainer and play pages. They inherit the dark theme and
  tokens; their layouts stay as they are.
- Turn and river study, which waits for the data.
