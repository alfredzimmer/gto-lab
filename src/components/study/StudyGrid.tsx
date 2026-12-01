"use client";

/**
 * 13x13 strategy grid with a side panel, for the study pages.
 *
 * Each cell's colored fill rises with how much of that hand class is in the
 * acting player's range (`weight`), and is split left-to-right by the action
 * mix. The side panel shows the range-wide action breakdown and, for the
 * hovered or selected hand, its mix and (postflop) every combo separately.
 */

import { useState } from "react";
import { CardChip } from "./ActionStrip";

export interface StudyAction {
  token: string;
  name: string;
  color: string;
}

export interface StudyCombo {
  /** four characters, e.g. "AhKd" */
  cards: string;
  probs: number[];
  /** share of this combo in the range, 0..1 */
  weight: number;
}

export interface StudyCell {
  label: string;
  /** share of the class's combos in the range, 0..1 (fill height) */
  weight: number;
  /** action mix over the in-range combos; null when not in range */
  probs: number[] | null;
  /** per-combo detail (postflop); empty when suits don't matter */
  combos: StudyCombo[];
}

function MixBar({
  probs,
  actions,
  className,
}: {
  probs: number[];
  actions: StudyAction[];
  className: string;
}) {
  return (
    <span
      className={`flex overflow-hidden ${className}`}
      style={{ gap: "1px" }}
    >
      {probs.map((p, i) =>
        p > 0.001 ? (
          <span
            key={actions[i].token}
            style={{ width: `${p * 100}%`, background: actions[i].color }}
          />
        ) : null,
      )}
    </span>
  );
}

function pct(x: number) {
  return `${(x * 100).toFixed(1)}%`;
}

export default function StudyGrid({
  cells,
  actions,
  aggregate,
  totalCombos,
  rangeTitle,
  reserve = 300,
}: {
  cells: StudyCell[];
  actions: StudyAction[];
  aggregate: number[];
  /** combos in the acting range (weighted), for the "combos" column */
  totalCombos: number;
  rangeTitle: string;
  /** px of page height used above/below the grid; sizes the grid to fit */
  reserve?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const label = hover ?? pinned;
  const detail = label ? cells.find((c) => c.label === label) : undefined;

  return (
    <div className="flex flex-col lg:flex-row gap-4">
      {/* From lg up (grid beside the panel) the grid is sized to fit the
          viewport height, never below 360px; stacked layouts use the full width. */}
      <div
        className="flex-1 min-w-0 lg:max-w-[max(360px,min(100%,calc(100vh-var(--grid-reserve))))]"
        style={{ "--grid-reserve": `${reserve}px` } as React.CSSProperties}
      >
        <div
          className="grid gap-[2px] select-none"
          style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))" }}
          onMouseLeave={() => setHover(null)}
        >
          {cells.map((cell) => (
            <button
              key={cell.label}
              type="button"
              onMouseEnter={() => setHover(cell.label)}
              onFocus={() => setHover(cell.label)}
              onClick={() =>
                setPinned(cell.label === pinned ? null : cell.label)
              }
              aria-label={cell.label}
              className={`relative aspect-square rounded-[3px] overflow-hidden bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                pinned === cell.label ? "ring-2 ring-ink" : ""
              }`}
              style={{ containerType: "inline-size" }}
            >
              {cell.probs && (
                <span
                  className="absolute inset-x-0 bottom-0 flex"
                  style={{
                    height: `${Math.max(cell.weight, 0.04) * 100}%`,
                    gap: "1px",
                  }}
                >
                  {cell.probs.map((p, i) =>
                    p > 0.001 ? (
                      <span
                        key={actions[i].token}
                        style={{
                          width: `${p * 100}%`,
                          background: actions[i].color,
                        }}
                      />
                    ) : null,
                  )}
                </span>
              )}
              <span
                className={`absolute left-[6%] top-[4%] font-semibold pointer-events-none ${
                  cell.probs ? "text-ink" : "text-ink-3"
                }`}
                style={{
                  fontSize: "clamp(7px, 26cqw, 15px)",
                  textShadow: cell.probs
                    ? "0 1px 2px rgba(0,0,0,0.8)"
                    : undefined,
                }}
              >
                {cell.label}
              </span>
            </button>
          ))}
        </div>
      </div>

      <aside className="lg:w-72 shrink-0 space-y-3">
        <section className="rounded-card bg-surface-1 border border-line p-3">
          <div className="flex items-baseline justify-between mb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-2">
              Strategy
            </h3>
            <span className="text-[11px] text-ink-3">{rangeTitle}</span>
          </div>
          <MixBar
            probs={aggregate}
            actions={actions}
            className="h-2.5 rounded-full mb-2.5"
          />
          <table className="w-full text-xs">
            <tbody>
              {actions.map((a, i) => (
                <tr key={a.token}>
                  <td className="py-1">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                      <span
                        className="w-2 h-2 rounded-[2px]"
                        style={{ background: a.color }}
                      />
                      {a.name}
                    </span>
                  </td>
                  <td className="py-1 text-right font-mono tabular-nums text-ink">
                    {pct(aggregate[i])}
                  </td>
                  <td className="py-1 pl-3 text-right font-mono tabular-nums text-ink-3">
                    {(aggregate[i] * totalCombos).toFixed(1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1 text-right text-[10px] text-ink-3">
            frequency · combos
          </div>
        </section>

        <section className="rounded-card bg-surface-1 border border-line p-3 min-h-[120px]">
          {!detail ? (
            <p className="text-xs text-ink-3">
              Hover a hand to see its strategy. Click to pin it.
            </p>
          ) : (
            <>
              <div className="flex items-baseline justify-between mb-2">
                <h3 className="text-sm font-semibold text-ink">
                  {detail.label}
                </h3>
                <span className="text-[11px] text-ink-3">
                  {detail.probs
                    ? `${pct(detail.weight)} in range`
                    : "not in range"}
                </span>
              </div>
              {detail.probs && (
                <>
                  <MixBar
                    probs={detail.probs}
                    actions={actions}
                    className="h-2 rounded-full mb-2"
                  />
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 mb-2">
                    {actions.map((a, i) => (
                      <span
                        key={a.token}
                        className="inline-flex items-center gap-1 text-[11px] tabular-nums text-ink-2"
                      >
                        <span
                          aria-hidden
                          className="w-1.5 h-1.5 rounded-[1px]"
                          style={{ background: a.color }}
                        />
                        <span className="text-ink">{a.name}</span>
                        {pct(detail.probs?.[i] ?? 0)}
                      </span>
                    ))}
                  </div>
                </>
              )}
              {detail.combos.length > 0 && (
                <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                  {detail.combos.map((c) => (
                    <div
                      key={c.cards}
                      className={`flex items-center gap-2 ${c.weight < 0.005 ? "opacity-40" : ""}`}
                    >
                      <span className="flex gap-0.5 shrink-0">
                        <CardChip card={c.cards.slice(0, 2)} size="sm" />
                        <CardChip card={c.cards.slice(2, 4)} size="sm" />
                      </span>
                      <MixBar
                        probs={c.probs}
                        actions={actions}
                        className="flex-1 h-2 rounded-full"
                      />
                      <span className="w-10 text-right text-[10px] font-mono tabular-nums text-ink-3">
                        {pct(c.weight)}
                      </span>
                    </div>
                  ))}
                  <div className="text-right text-[10px] text-ink-3">
                    combo weight in range
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </aside>
    </div>
  );
}
