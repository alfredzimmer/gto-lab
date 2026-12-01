"use client";

import { useState } from "react";
import type {
  ComboStrategy,
  RangeCell,
  RangeGrid as RangeGridData,
} from "@/lib/gto/ranges";
import { intToCard } from "@/lib/gto/strategy";

/** action token -> validated palette CSS var (see globals.css) */
const ACTION_COLORS: Record<string, string> = {
  f: "var(--gto-fold)",
  c: "var(--gto-call)",
  b0: "var(--gto-raise-half)",
  b1: "var(--gto-raise-pot)",
  b2: "var(--gto-raise-over)",
  a: "var(--gto-allin)",
};

const SUIT_SYMBOLS: Record<string, string> = {
  clubs: "♣",
  diamonds: "♦",
  hearts: "♥",
  spades: "♠",
};

/** A single card rendered as rank+suit glyph, red for hearts/diamonds. */
function CardToken({ c }: { c: number }) {
  const card = intToCard(c);
  const red = card.suit === "hearts" || card.suit === "diamonds";
  return (
    <span
      className={`font-mono font-semibold ${
        red
          ? "text-red-600 dark:text-red-400"
          : "text-slate-900 dark:text-white"
      }`}
    >
      {card.rank}
      {SUIT_SYMBOLS[card.suit]}
    </span>
  );
}

/** Horizontal action-mix bar shared by the aggregate, cell, and combo rows. */
function MixBar({
  probs,
  actions,
  className,
  colorOf,
}: {
  probs: number[];
  actions: string[];
  className: string;
  colorOf: (a: string) => string;
}) {
  return (
    <span
      className={`flex overflow-hidden ${className}`}
      style={{ gap: "1px" }}
    >
      {probs.map((p, i) =>
        p > 0.001 ? (
          <span
            key={actions[i]}
            style={{
              width: `${p * 100}%`,
              background: colorOf(actions[i]),
            }}
          />
        ) : null,
      )}
    </span>
  );
}

const ACTION_NAMES: Record<string, string> = {
  f: "Fold",
  c: "Check / Call",
  b0: "Bet/Raise ½ pot",
  b1: "Bet/Raise pot",
  b2: "Bet/Raise 2× pot",
  a: "All-in",
};

/**
 * Per-combo strategy breakdown for one hand class. Shown only when the exact
 * suits change the play (a flush draw bets where the off-suit combos check);
 * lists every live combo separately. Returns null when all combos play the
 * same — then the class table above already says everything.
 */
function ComboBreakdown({
  combos,
  actions,
  colorOf,
  nameOf,
}: {
  combos: ComboStrategy[];
  actions: string[];
  colorOf: (a: string) => string;
  nameOf: (a: string) => string;
}) {
  const distinct = new Set(
    combos.map((c) => c.probs.map((v) => v.toFixed(4)).join(",")),
  ).size;
  if (distinct < 2) return null;

  return (
    <div className="mt-3">
      <div
        className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-1.5"
        title="These combos play differently because of their exact suits — e.g. one makes a flush draw with the board and the others don't"
      >
        Combos
      </div>
      <div className="space-y-2.5">
        {combos.map((c) => (
          <div key={`${c.cards[0]}-${c.cards[1]}`} className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex gap-0.5 text-xs shrink-0">
                <CardToken c={c.cards[0]} />
                <CardToken c={c.cards[1]} />
              </span>
              <MixBar
                probs={c.probs}
                actions={actions}
                className="flex-1 h-2.5 rounded-full"
                colorOf={colorOf}
              />
            </div>
            {/* Exact per-action probabilities, same order/colors as the bar
                and the class table above. */}
            <div className="flex flex-wrap gap-x-2.5 gap-y-0.5">
              {actions.map((a, i) => (
                <span
                  key={a}
                  title={nameOf(a)}
                  className="inline-flex items-center gap-1 text-[10px] tabular-nums text-slate-500 dark:text-slate-400"
                >
                  <span
                    className="w-1.5 h-1.5 rounded-[1px] inline-block"
                    style={{ background: colorOf(a) }}
                  />
                  <span className="font-medium text-slate-900 dark:text-white">
                    {(c.probs[i] * 100).toFixed(0)}%
                  </span>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

interface RangeGridProps {
  grid: RangeGridData;
  /** Per-action colors; defaults to the heads-up model's action palette. */
  colors?: Record<string, string>;
  /** Per-action display names; defaults to the heads-up model's names. */
  names?: Record<string, string>;
  /** Legend label for cells without a strategy (default: blocked by board). */
  emptyLabel?: string;
  /** Detail-panel text for such a cell. */
  emptyNote?: string;
}

function CellFill({
  cell,
  actions,
  colorOf,
}: {
  cell: RangeCell;
  actions: string[];
  colorOf: (a: string) => string;
}) {
  if (!cell.probs) {
    return (
      <div
        className="absolute inset-0"
        style={{ background: "var(--gto-blocked)" }}
      />
    );
  }
  return (
    <div className="absolute inset-0 flex" style={{ gap: "1px" }}>
      {cell.probs.map((p, i) =>
        p > 0.001 ? (
          <div
            key={actions[i]}
            style={{
              width: `${p * 100}%`,
              background: colorOf(actions[i]),
            }}
          />
        ) : null,
      )}
    </div>
  );
}

export default function RangeGrid({
  grid,
  colors,
  names,
  emptyLabel = "Blocked by board",
  emptyNote = "No live combos — all blocked by the board.",
}: RangeGridProps) {
  const colorOf = (a: string) => colors?.[a] ?? ACTION_COLORS[a];
  const nameOf = (a: string) => names?.[a] ?? ACTION_NAMES[a] ?? a;
  // Keep only the label: cells are rebuilt whenever the node changes, so a
  // stored cell object would show the previous node's probabilities.
  const [focusLabel, setFocusLabel] = useState<string | null>(null);
  const focus = focusLabel
    ? (grid.cells.find((c) => c.label === focusLabel) ?? null)
    : null;
  // Cells arrive in row-major order (13 x 13, A -> 2 on both axes).
  const detail = focus ?? grid.cells.find((c) => c.label === "AA") ?? null;

  return (
    <div className="flex flex-col lg:flex-row gap-4">
      <div className="flex-1 min-w-0">
        <div
          className="grid gap-[2px] select-none"
          style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))" }}
          onMouseLeave={() => setFocusLabel(null)}
        >
          {grid.cells.map((cell) => (
            <button
              key={cell.label}
              type="button"
              onMouseEnter={() => setFocusLabel(cell.label)}
              onFocus={() => setFocusLabel(cell.label)}
              onClick={() => setFocusLabel(cell.label)}
              className="relative aspect-square rounded-[3px] overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-blue-500 cursor-crosshair"
              style={{ containerType: "inline-size" }}
              aria-label={cell.label}
            >
              <CellFill cell={cell} actions={grid.actions} colorOf={colorOf} />
              <span
                className="absolute inset-0 flex items-center justify-center font-bold text-white pointer-events-none"
                style={{
                  fontSize: "clamp(8px, 34cqw, 26px)",
                  textShadow:
                    "0 1px 3px rgba(0,0,0,0.85), 0 0 2px rgba(0,0,0,0.9)",
                }}
              >
                {cell.label}
              </span>
            </button>
          ))}
        </div>

        {/* Legend — identity is never color-alone. Below `sm` the two
            breakdown tables carry the same swatches, so only the one label
            they lack needs repeating here. */}
        <div className="flex flex-wrap gap-x-3 sm:gap-x-4 gap-y-1 mt-2 sm:mt-3">
          {grid.actions.map((a) => (
            <span
              key={a}
              className="hidden sm:inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400"
            >
              <span
                className="w-3 h-3 rounded-[2px] inline-block"
                style={{ background: colorOf(a) }}
              />
              {nameOf(a)}
            </span>
          ))}
          <span className="inline-flex items-center gap-1.5 text-[10px] sm:text-xs text-slate-600 dark:text-slate-400">
            <span
              className="w-3 h-3 rounded-[2px] inline-block"
              style={{ background: "var(--gto-blocked)" }}
            />
            {emptyLabel}
          </span>
        </div>
      </div>

      {/* Hover / tap detail panel — the tooltip layer plus table view.
          Range total and the focused cell sit side by side on a phone; the
          panel is a single narrow column from `lg` up. */}
      <div className="lg:w-56 shrink-0">
        <div className="bg-slate-50 dark:bg-slate-800/50 rounded-lg border border-slate-100 dark:border-slate-800 p-2.5 sm:p-3 sticky top-16 lg:top-20 grid grid-cols-2 lg:grid-cols-1 gap-x-4">
          <div>
            <div className="text-[10px] sm:text-xs font-medium text-slate-400 uppercase tracking-wider mb-1.5 sm:mb-2">
              Range total
            </div>
            <div
              className="h-2 sm:h-3 flex rounded-full overflow-hidden mb-1"
              style={{ gap: "1px" }}
            >
              {grid.aggregate.map((p, i) =>
                p > 0.001 ? (
                  <div
                    key={grid.actions[i]}
                    style={{
                      width: `${p * 100}%`,
                      background: colorOf(grid.actions[i]),
                    }}
                  />
                ) : null,
              )}
            </div>
            <table className="w-full text-[11px] sm:text-xs lg:mb-3">
              <tbody>
                {grid.actions.map((a, i) => (
                  <tr key={a}>
                    <td className="py-0.5 text-slate-600 dark:text-slate-400">
                      <span
                        className="w-2 h-2 rounded-[2px] inline-block mr-1.5"
                        style={{ background: colorOf(a) }}
                      />
                      {nameOf(a)}
                    </td>
                    <td className="py-0.5 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                      {(grid.aggregate[i] * 100).toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {detail && (
            <div>
              <div className="text-[10px] sm:text-xs font-medium text-slate-400 uppercase tracking-wider mb-1.5 sm:mb-1">
                {detail.label}
                <span className="ml-2 normal-case font-normal">
                  {detail.combos} combo{detail.combos === 1 ? "" : "s"}
                </span>
              </div>
              {detail.probs ? (
                <table className="w-full text-[11px] sm:text-xs">
                  <tbody>
                    {grid.actions.map((a, i) => (
                      <tr key={a}>
                        <td className="py-0.5 text-slate-600 dark:text-slate-400">
                          <span
                            className="w-2 h-2 rounded-[2px] inline-block mr-1.5"
                            style={{ background: colorOf(a) }}
                          />
                          {nameOf(a)}
                        </td>
                        <td className="py-0.5 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                          {((detail.probs?.[i] ?? 0) * 100).toFixed(1)}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="text-xs text-slate-500">{emptyNote}</div>
              )}

              <ComboBreakdown
                combos={detail.comboList}
                actions={grid.actions}
                colorOf={colorOf}
                nameOf={nameOf}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
