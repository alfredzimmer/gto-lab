# 4. Design Tokens

Defined in `src/app/globals.css`. Each `--color-*` token is also a Tailwind
utility, e.g. `bg-surface-1`, `text-ink-2`, `border-line`. The app is dark
only: `html` always carries `.dark`.

## Colour

| Token | Value | Use | Contrast as text |
|---|---|---|---|
| `surface-0` | #0b0f17 | Page background | — |
| `surface-1` | #121a27 | Panels, cards | — |
| `surface-2` | #1a2435 | Raised controls, hover, chips | — |
| `line` / `line-strong` | #243044 / #33415a | Borders, dividers | — |
| `ink` | #e6ebf2 | Primary text | 14.6:1 on surface-1 |
| `ink-2` | #a3afc2 | Secondary text | 7.9:1 on surface-1 |
| `ink-3` | #7d8aa0 | Meta text | 5.0:1 on surface-1 (not on surface-2: 4.46) |
| `accent` | #38bdf8 | Focus, selection, links | 8.2:1 |
| `warn` | #fbbf24 | Rare-line warnings | 10.5:1 |

**Action colours** (`--gto-fold`, `--gto-call`, `--gto-raise-*`, `--gto-allin`):
- They are used as fills.
- As text, `raise-pot` is only 3.7:1 on panels. Labels are therefore `ink`
  text next to a coloured swatch, so colour is never the only signal.

## Type

| Font | Use |
|---|---|
| Geist Sans | Interface text |
| Geist Mono | Amounts |

All numbers use tabular figures.

| Size | Use |
|---|---|
| 11 px | Meta and footnotes |
| 12 px | Dense UI (strip, panel rows) |
| 14 px | Body, notices |
| 18 px | Page title |

Weights: 400 for body, 600 for labels and titles.

## Space, radius, elevation

- **Spacing:** the Tailwind 4 px scale. Gaps inside components are 4–8 px;
  gaps between components are 12 px; page padding is 12 px on phone and
  24 px on desktop.
- **Radius:** `card` 8 px for panels and strip cards, `chip` 4 px for
  playing cards and small buttons.
- **Elevation:** surface steps only (0 → 1 → 2) plus a 1 px `line` border.
  No shadows.
- **Focus:** a 2 px `accent` ring on every interactive element.
