# 8. Redesign Round 2: Terminal Style, One Continuous Line

_2026-11-30. Feedback on round 1: "ugly". Asks: learn from papertrade.xyz
and hyperliquid.xyz; don't split preflop and flop, make them one continuous
flow like GTO Wizard; ignore phone layouts for now._

## What the references do

Studied from live screenshots on 2026-11-30.

### Hyperliquid (trade view)

- **Layout:** a full-bleed terminal. There is no centred container; panels
  sit flush and are separated by 1 px seams.
- **Colour:**
  - near-black, teal-tinted surfaces;
  - one mint accent;
  - red and green only for meaning.
- **Text:** a dense 12 px base with monospaced, tabular numbers.
- **Market header:** each stat has a small label above its value.
- **Tabs:** thin underlined text, not pills.
- **Order book:** rows carry depth bars behind them.
- **Status bar:** a slim bar at the bottom.

### papertrade

- **Colour:** warm paper with ink and a single deep accent.
- **Labels:** uppercase, letter-spaced mono micro-labels.
- **Controls:** bracketed text, e.g. `[ TRADE ]`.
- **Texture:** a ticker tape and ASCII backdrop.
- **App panel:** the same terminal density as Hyperliquid.

Its trading app was on a domain the browser wasn't approved for, so only
the landing page and its app preview were studied.

## Decisions

| Area | Decision | From |
|---|---|---|
| Structure | `/study` fills the viewport: market header, action line, then grid on the left and Strategy + Hand panels on the right, then a status bar. All seams are 1 px. | Hyperliquid |
| Palette | Teal-black surfaces (`#0a1216`, `#0f1a1f`, `#15242a`), mint accent `#50d2c1`. All text tokens pass 4.5:1 on surfaces 0 and 1. | Hyperliquid |
| Type | Mono uppercase micro-labels (`Label`); tabular mono numbers; bracketed secondary controls. | papertrade |
| Strategy | An order-book-style table: action, freq, combos, with a depth bar showing frequency. | Hyperliquid |
| Flow | **One line from preflop to the flop.** Preflop actions, then a "Deal the flop" slot listing the solved boards, then flop actions, all in one strip. Any card rewinds the line to that point. While dealing, the grid shows each player's range to the flop (BB / BTN toggle). | GTO Wizard |
| Routes | `/preflop` and `/postflop` redirect to `/study`. Nav: Study, with `[ HU model ]` on the right. Practice and Play were removed: their old layouts didn't fit the product. | IA (03), user feedback |
| Phones | Not designed this round (user request). The layout assumes a desktop viewport. | — |

## Review (Chrome, 1468×812)

### Fixed

| # | Finding | Fix |
|---|---|---|
| 1 | The grid sat centred in a wide panel with dead margins. | The grid panel is a square at full height; the Strategy and Hand panels take the remaining width. |
| 2 | "Raise 2.5" was truncated in strip cards. | Cards are 100 px wide. |
| 3 | The range-only fill in solid mint was louder than any action colour. | It is muted (45% mint) and reads as presence, not as an action. |

### Checked

- **Preflop:** UTG root, then the BTN open line: SB 3-bets or folds, BB
  defends.
- **Dealing the flop:** two solved flops on offer. BB has 998 combos to the
  flop, 893 once K♥7♦2♣ is dealt (board card removal).
- **Flop decision:** BB checks 100%. BTN bets 33% 98.4% of the time, and the
  hand panel lists QQ combo by combo.
