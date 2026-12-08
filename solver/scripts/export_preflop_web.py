"""Trim the preflop solution for the web app's /preflop page.

Usage:
  python scripts/export_preflop_web.py \
      [poker_solver/preflop/preflop_6max.json] [../public/data/preflop-6max.json]

Keeps every decision node's strategy (3 decimals) plus the spot metadata the
page shows when a hand reaches the flop; drops the postflop ranges, which the
page recomputes from the strategies.
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "poker_solver/preflop/preflop_6max.json"
DST = ROOT.parent / "public/data/preflop-6max.json"


def web_payload(d: dict) -> dict:
    """The trimmed structure written to public/data (also used by the sync test)."""
    cfg = d["config"]
    out = {
        "positions": cfg["positions"],
        "blinds": dict(cfg["blinds"]),
        "stack": cfg["stack"],
        "classes": d["classes"],
        "iterations": d["iterations"],
        "nashConvBB": d["nash_conv_bb"],
        "nodes": [
            {
                "path": n["path"],
                "position": n["position"],
                "actions": n["actions"],
                "trained": n["trained"],
                "rare": n["rare"],
                "strategy": [[round(p, 3) for p in row] for row in n["strategy"]],
                # Per-action EVs (bb) for the trainer's EV-loss grading.
                **(
                    {"ev": [[None if v is None else round(v, 2) for v in row] for row in n["ev"]]}
                    if n.get("ev")
                    else {}
                ),
            }
            for n in d["nodes"]
        ],
        "spots": [
            {k: s[k] for k in ("id", "path", "matchup", "pot_type", "rare", "ip", "oop", "pot", "stack")}
            for s in d["spots"]
        ],
        "folds": d["folds"],
    }
    return out


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else SRC
    dst = Path(sys.argv[2]) if len(sys.argv) > 2 else DST
    out = web_payload(json.loads(src.read_text()))
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {dst} ({dst.stat().st_size // 1024} KB, {len(out['nodes'])} nodes)")


if __name__ == "__main__":
    main()
