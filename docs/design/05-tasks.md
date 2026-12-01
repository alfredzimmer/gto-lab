# 5. Tasks

Order: foundation, then core UI, then responsive and polish, then review.

| # | Task | Depends on | Status |
|---|---|---|---|
| T1 | Design tokens in `globals.css`: surfaces, ink, accent, warn, radii, action colours. App forced dark (`html.dark`). | — | done |
| T2 | Top nav per IA: Study / Practice / Play / HU Model. Study is active on `/preflop` and `/postflop`. | T1 | done |
| T3 | `StudyShell`: Preflop · Flop sub-tabs, spot bar, Back/Reset, notices. Shared by both study pages. | T1 | done |
| T4 | Study components on tokens. ActionStrip labels use ink text with a coloured swatch (contrast). StudyGrid sized to the viewport. | T1 | done |
| T5 | Preflop → flop handoff (`/postflop?spot=`). A message and the available spots when the flop isn't solved. | T3 | done |
| T6 | Responsive and a11y: phone stacking, focus rings, aria labels, button names, contrast checks. | T4 | done (phone screenshots not re-verified, see 07) |
| T7 | Design review: screenshot each page and state at desktop and phone width, critique, fix (see `07-design-review.md`). | T1–T6 | done |
