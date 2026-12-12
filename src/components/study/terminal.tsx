"use client";

/**
 * Terminal-style study components:
 * flush panels with 1px seams, uppercase mono micro-labels, dense tabular
 * numbers, one mint accent. Action colours are fills; action names are ink
 * text next to a swatch, so colour is never the only signal.
 */

import { type ReactNode, useEffect, useRef, useState } from "react";
import { type EquityCurve, pointAt } from "@/lib/gto/equity-chart";
import type { RangeStats } from "@/lib/gto/postflop";

/* ---------- primitives ---------- */

export function Label({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`font-mono text-[10px] uppercase tracking-[0.12em] text-ink-3 ${className}`}
    >
      {children}
    </span>
  );
}

export function Panel({
  title,
  right,
  children,
  className = "",
}: {
  title: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`bg-surface-1 flex flex-col min-h-0 ${className}`}>
      <header className="h-8 shrink-0 px-3 flex items-center justify-between border-b border-line">
        <Label>{title}</Label>
        {right && (
          <span className="text-[11px] text-ink-2 font-mono">{right}</span>
        )}
      </header>
      <div className="flex-1 min-h-0">{children}</div>
    </section>
  );
}

/** Label-above-value stat, as in exchange market headers. */
export function Stat({
  label,
  value,
  title,
}: {
  label: string;
  value: React.ReactNode;
  title?: string;
}) {
  return (
    <div className="flex flex-col leading-tight" title={title}>
      <Label className="!tracking-[0.08em]">{label}</Label>
      <span className="font-mono text-[13px] text-ink tabular-nums">
        {value}
      </span>
    </div>
  );
}

export function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="w-2 h-2 shrink-0 rounded-[2px]"
      style={{ background: color }}
    />
  );
}

const SUIT: Record<string, { glyph: string; cls: string; name: string }> = {
  s: { glyph: "♠", cls: "text-ink", name: "spades" },
  h: { glyph: "♥", cls: "text-[#ff7a8a]", name: "hearts" },
  d: { glyph: "♦", cls: "text-[#6cb6ff]", name: "diamonds" },
  c: { glyph: "♣", cls: "text-accent", name: "clubs" },
};

export function CardChip({
  card,
  size = "md",
}: {
  card: string;
  size?: "xs" | "sm" | "md";
}) {
  const s = SUIT[card[1]];
  return (
    <span
      role="img"
      aria-label={`${card[0]} of ${s?.name ?? card[1]}`}
      className={`inline-flex items-center justify-center gap-px rounded-chip bg-surface-2 border border-line-strong font-mono font-semibold ${
        size === "xs"
          ? "h-[18px] w-full px-0.5 text-[11px] leading-none"
          : size === "sm"
            ? "h-6 px-1 text-[12px]"
            : "h-8 px-1.5 text-sm"
      } ${s?.cls ?? ""}`}
    >
      <span aria-hidden>{card[0]}</span>
      <span aria-hidden className="text-[0.85em]">
        {s?.glyph}
      </span>
    </span>
  );
}

/* ---------- action line ---------- */

export interface LineOption {
  token: string;
  label: string;
  freq: number;
  color: string;
}

export type LineItem = (
  | { kind: "action"; who: string; text: string; color?: string }
  | { kind: "board"; street: string; cards: string[] }
) & {
  onRewind?: () => void;
  /** after the point on screen: kept until replaced or undone, shown dimmed */
  future?: boolean;
};

/**
 * The whole hand as one row: preflop actions, the flop, flop actions, and
 * the player to act (or a picker) in the highlighted slot. Going back to an
 * earlier decision keeps the rest of the line, dimmed after the slot;
 * clicking a dimmed item jumps forward through it.
 */
export function ActionLine({
  items,
  current,
}: {
  items: LineItem[];
  current?: React.ReactNode;
}) {
  const split = items.findIndex((it) => it.future);
  const at = split < 0 ? items.length : split;
  // A long hand scrolls sideways: keep the decision on screen as it moves.
  const slotRef = useRef<HTMLLIElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the slot moves along the line
  useEffect(() => {
    slotRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [at, items.length]);
  const slot = current ? (
    <li
      key="current"
      ref={slotRef}
      className="shrink-0 bg-surface-2 border-t-2 border-accent"
    >
      {current}
    </li>
  ) : null;
  // Fixed height, so the page below doesn't jump between decisions with 2
  // and 4 options. Everything that goes in the slot is laid out compactly
  // enough to fit (a decision with four options, the turn/river picker).
  return (
    <ol
      aria-label="Action line"
      className="flex items-stretch gap-px bg-line overflow-x-auto h-[var(--line-h)]"
    >
      {items.flatMap((it, i) => [
        i === at ? slot : null,
        it.kind === "board" ? (
          <li
            key={`b${i}`}
            className={`shrink-0 bg-surface-1 ${it.future ? "opacity-40 hover:opacity-80" : ""}`}
          >
            <button
              type="button"
              onClick={it.onRewind}
              disabled={!it.onRewind}
              aria-label={
                it.future
                  ? `${it.street} ${it.cards.join(" ")}. Jump forward to here`
                  : `${it.street} ${it.cards.join(" ")}. Choose another ${it.street.toLowerCase()}`
              }
              className="h-full px-3 py-2 flex flex-col justify-center gap-1 hover:bg-surface-2 disabled:hover:bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <Label>{it.street}</Label>
              <span className="flex gap-1">
                {it.cards.map((c) => (
                  <CardChip key={c} card={c} size="sm" />
                ))}
              </span>
            </button>
          </li>
        ) : (
          <li
            key={`a${i}`}
            className={`shrink-0 bg-surface-1 ${it.future ? "opacity-40 hover:opacity-80" : ""}`}
          >
            <button
              type="button"
              onClick={it.onRewind}
              aria-label={
                it.future
                  ? `${it.who} ${it.text}. Jump forward to here`
                  : `${it.who} ${it.text}. Go back to this decision`
              }
              className="h-full w-[100px] px-3 py-2 text-left hover:bg-surface-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            >
              <Label>{it.who}</Label>
              <span className="mt-1 flex items-center gap-1.5 text-[12px] font-medium text-ink truncate">
                {it.color && <Swatch color={it.color} />}
                <span className="truncate">{it.text}</span>
              </span>
            </button>
          </li>
        ),
      ])}
      {at === items.length && slot}
      <li aria-hidden className="flex-1 bg-surface-1" />
    </ol>
  );
}

/** Options of the player to act, inside the highlighted slot. */
export function ToAct({
  who,
  sub,
  options,
  onPick,
  lineNext,
}: {
  who: string;
  sub?: string;
  options: LineOption[];
  onPick: (token: string) => void;
  /** the action the kept line takes next (picking it steps forward) */
  lineNext?: string;
}) {
  return (
    <div className="px-3 py-1.5 min-w-[190px]">
      <div className="flex items-baseline justify-between gap-3 leading-4">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
          {who} to act
        </span>
        {sub && <span className="font-mono text-[11px] text-ink-3">{sub}</span>}
      </div>
      <div className="mt-0.5 flex flex-col">
        {options.map((o) => (
          <button
            key={o.token}
            type="button"
            onClick={() => onPick(o.token)}
            title={o.token === lineNext ? "Next on the line" : undefined}
            className={`group flex items-center justify-between gap-4 rounded-chip px-1.5 leading-[19px] -mx-1.5 hover:bg-surface-1 outline-none focus-visible:ring-2 focus-visible:ring-accent ${o.token === lineNext ? "ring-1 ring-line-strong" : ""}`}
          >
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
              <Swatch color={o.color} />
              {o.label}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-ink-2 group-hover:text-ink">
              {(o.freq * 100).toFixed(1)}%
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------- grid + panels ---------- */

export interface GridAction {
  token: string;
  name: string;
  color: string;
}

export interface GridCombo {
  cards: string;
  probs: number[];
  weight: number;
  /** expected pot share (bb) and equity, when the solve has node details */
  ev?: number;
  equity?: number;
}

export interface GridCell {
  label: string;
  /** share of the class's combos in the range, 0..1 (fill height) */
  weight: number;
  probs: number[] | null;
  combos: GridCombo[];
  /** reach-weighted class EV (bb pot share) and equity, when available */
  ev?: number;
  equity?: number;
}

export function RangeGrid({
  cells,
  actions,
  focus,
  pinned,
  onHover,
  onPin,
}: {
  cells: GridCell[];
  actions: GridAction[];
  focus: string | null;
  pinned: string | null;
  onHover: (label: string | null) => void;
  onPin: (label: string) => void;
}) {
  return (
    <div
      className="grid gap-px bg-surface-0 p-px aspect-square h-full max-w-full mx-auto select-none"
      style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))" }}
      onMouseLeave={() => onHover(null)}
    >
      {cells.map((cell) => (
        <button
          key={cell.label}
          type="button"
          onMouseEnter={() => onHover(cell.label)}
          onFocus={() => onHover(cell.label)}
          onBlur={() => onHover(null)}
          onClick={() => onPin(cell.label)}
          aria-label={cell.label}
          aria-pressed={pinned === cell.label}
          className={`relative overflow-hidden bg-surface-2 outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-accent ${
            pinned === cell.label
              ? "z-10 ring-2 ring-ink"
              : focus === cell.label
                ? "z-10 ring-1 ring-ink-2"
                : ""
          }`}
          style={{ containerType: "inline-size" }}
        >
          {cell.probs && (
            <span
              className="absolute inset-x-0 bottom-0 flex flex-row-reverse"
              style={{ height: `${Math.max(cell.weight, 0.04) * 100}%` }}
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
            className={`absolute left-[7%] top-[5%] font-mono font-semibold pointer-events-none ${
              cell.probs ? "text-white" : "text-ink-3/70"
            }`}
            style={{
              fontSize: "clamp(8px, 24cqw, 14px)",
              textShadow: cell.probs ? "0 1px 2px rgba(0,0,0,0.85)" : undefined,
            }}
          >
            {cell.label}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Order-book style action table: depth bar = frequency. */
export function StrategyBook({
  actions,
  aggregate,
  totalCombos,
  hovered,
  onHover,
}: {
  actions: GridAction[];
  aggregate: number[];
  totalCombos: number;
  /** index of the action being hovered (filters the grid) */
  hovered?: number | null;
  onHover?: (index: number | null) => void;
}) {
  return (
    <div className="text-[12px]" onMouseLeave={() => onHover?.(null)}>
      <div className="grid grid-cols-[1fr_64px_64px] px-3 h-7 items-center border-b border-line">
        <Label>Action</Label>
        <Label className="text-right">Freq</Label>
        <Label className="text-right">Combos</Label>
      </div>
      {actions.map((a, i) => (
        <button
          key={a.token}
          type="button"
          onMouseEnter={() => onHover?.(i)}
          onFocus={() => onHover?.(i)}
          onBlur={() => onHover?.(null)}
          title={`Hover to see which hands ${a.name.toLowerCase()}`}
          aria-label={`${a.name}: ${(aggregate[i] * 100).toFixed(1)}%, ${(aggregate[i] * totalCombos).toFixed(1)} combos. Shows which hands take it.`}
          className={`relative w-full grid grid-cols-[1fr_64px_64px] px-3 h-7 items-center text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
            hovered === i ? "bg-surface-2" : ""
          }`}
        >
          <span
            aria-hidden
            className={`absolute inset-y-0.5 left-0 ${hovered === i ? "opacity-50" : "opacity-25"}`}
            style={{ width: `${aggregate[i] * 100}%`, background: a.color }}
          />
          <span className="relative flex items-center gap-1.5 font-medium text-ink">
            <Swatch color={a.color} />
            {a.name}
          </span>
          <span className="relative text-right font-mono tabular-nums text-ink">
            {(aggregate[i] * 100).toFixed(1)}%
          </span>
          <span className="relative text-right font-mono tabular-nums text-ink-2">
            {(aggregate[i] * totalCombos).toFixed(1)}
          </span>
        </button>
      ))}
    </div>
  );
}

/** Hands taking one action, most often first (shown while an action is hovered). */
export function ActionHands({
  cells,
  action,
  index,
  limit = 18,
}: {
  cells: GridCell[];
  action: GridAction;
  index: number;
  limit?: number;
}) {
  const rows = cells
    .filter((c) => c.probs && c.probs[index] > 0.005)
    .map((c) => ({
      label: c.label,
      freq: c.probs?.[index] ?? 0,
      share: (c.probs?.[index] ?? 0) * c.weight,
    }))
    .sort((a, b) => b.freq - a.freq || b.share - a.share)
    .slice(0, limit);
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="px-3 py-2 border-b border-line flex items-center gap-1.5 text-[12px] text-ink">
        <Swatch color={action.color} />
        Hands that{" "}
        <span className="font-semibold">{action.name.toLowerCase()}</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-3 text-[12px] text-ink-3">
          No hand takes this action.
        </p>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto">
          <div className="grid grid-cols-[56px_1fr_52px] px-3 h-7 items-center sticky top-0 bg-surface-1 border-b border-line">
            <Label>Hand</Label>
            <Label>How often</Label>
            <span />
          </div>
          {rows.map((r) => (
            <div
              key={r.label}
              className="grid grid-cols-[56px_1fr_52px] gap-2 px-3 h-7 items-center"
            >
              <span className="font-mono text-[12px] font-semibold text-ink">
                {r.label}
              </span>
              <span className="h-1.5 rounded-full bg-surface-2 overflow-hidden">
                <span
                  className="block h-full"
                  style={{
                    width: `${r.freq * 100}%`,
                    background: action.color,
                  }}
                />
              </span>
              <span className="text-right font-mono text-[11px] tabular-nums text-ink-2">
                {(r.freq * 100).toFixed(0)}%
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MixBar({
  probs,
  actions,
}: {
  probs: number[];
  actions: GridAction[];
}) {
  return (
    <span className="flex flex-row-reverse h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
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

/** Detail for one hand class: its mix and, postflop, every combo. */
export function HandDetail({
  cell,
  actions,
}: {
  cell: GridCell | undefined;
  actions: GridAction[];
}) {
  if (!cell) {
    return (
      <p className="px-3 py-3 text-[12px] text-ink-3">
        Hover a hand for its strategy. Click to pin.
      </p>
    );
  }
  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="px-3 py-2 border-b border-line">
        <div className="flex items-baseline justify-between">
          <span className="font-mono text-[15px] font-semibold text-ink">
            {cell.label}
          </span>
          <span className="font-mono text-[11px] text-ink-3">
            {cell.probs
              ? `${(cell.weight * 100).toFixed(1)}% in range`
              : "not in range"}
          </span>
        </div>
        {cell.probs && cell.ev !== undefined && cell.equity !== undefined && (
          <div className="mt-1 flex gap-4 font-mono text-[11px] tabular-nums text-ink-2">
            <span>
              <span className="text-ink-3">EV </span>
              {cell.ev.toFixed(2)} bb
            </span>
            <span>
              <span className="text-ink-3">Equity </span>
              {(cell.equity * 100).toFixed(1)}%
            </span>
          </div>
        )}
        {cell.probs && (
          <>
            <div className="mt-2">
              <MixBar probs={cell.probs} actions={actions} />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">
              {actions.map((a, i) => (
                <span
                  key={a.token}
                  className="flex items-center gap-1 text-[11px] text-ink-2"
                >
                  <Swatch color={a.color} />
                  <span className="text-ink">{a.name}</span>
                  <span className="font-mono tabular-nums">
                    {((cell.probs?.[i] ?? 0) * 100).toFixed(1)}%
                  </span>
                </span>
              ))}
            </div>
          </>
        )}
      </div>
      {cell.combos.length > 0 && (
        <ComboTable combos={cell.combos} actions={actions} />
      )}
    </div>
  );
}

/** Per-combo rows; EV and equity columns appear when the solve has them. */
function ComboTable({
  combos,
  actions,
}: {
  combos: GridCombo[];
  actions: GridAction[];
}) {
  const details = combos.some((c) => c.ev !== undefined);
  const cols = details
    ? "grid-cols-[64px_1fr_52px_44px_44px]"
    : "grid-cols-[64px_1fr_52px]";
  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div
        className={`grid ${cols} gap-2 px-3 h-7 items-center sticky top-0 bg-surface-1 border-b border-line`}
      >
        <Label>Combo</Label>
        <Label>Mix</Label>
        <Label className="text-right">Weight</Label>
        {details && <Label className="text-right">EV</Label>}
        {details && <Label className="text-right">Eq</Label>}
      </div>
      {combos.map((c) => (
        <div
          key={c.cards}
          className={`grid ${cols} gap-2 px-3 h-7 items-center ${c.weight < 0.005 ? "opacity-40" : ""}`}
        >
          <span className="flex gap-0.5">
            <CardChip card={c.cards.slice(0, 2)} size="sm" />
            <CardChip card={c.cards.slice(2, 4)} size="sm" />
          </span>
          <MixBar probs={c.probs} actions={actions} />
          <span className="text-right font-mono text-[11px] tabular-nums text-ink-2">
            {(c.weight * 100).toFixed(0)}%
          </span>
          {details && (
            <span className="text-right font-mono text-[11px] tabular-nums text-ink-2">
              {c.ev !== undefined ? c.ev.toFixed(1) : "–"}
            </span>
          )}
          {details && (
            <span className="text-right font-mono text-[11px] tabular-nums text-ink-2">
              {c.equity !== undefined ? `${(c.equity * 100).toFixed(0)}%` : "–"}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** Hover/pin state shared by the grid and the hand panel. */
export function useFocusCell() {
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  return {
    hover,
    pinned,
    focus: hover ?? pinned,
    setHover,
    togglePin: (l: string) => setPinned((p) => (p === l ? null : l)),
  };
}

const PICK_RANKS = "AKQJT98765432";
const PICK_SUITS = ["s", "h", "d", "c"];

/** 4×13 card picker; cards in `dead` are disabled. */
export function CardPicker({
  dead,
  selected,
  onPick,
  size = "sm",
}: {
  dead: Set<string>;
  /** cards picked so far (multi-card picks, e.g. a flop) */
  selected?: Set<string>;
  onPick: (card: string) => void;
  /** "xs" fits inside the action line */
  size?: "xs" | "sm";
}) {
  return (
    <div
      className="grid gap-0.5"
      style={{ gridTemplateColumns: "repeat(13, minmax(0, 1fr))" }}
    >
      {PICK_SUITS.map((s) =>
        [...PICK_RANKS].map((r) => {
          const card = r + s;
          const off = dead.has(card);
          return (
            <button
              key={card}
              type="button"
              disabled={off}
              onClick={() => onPick(card)}
              aria-label={`Deal ${card}`}
              aria-pressed={selected ? selected.has(card) : undefined}
              className={`flex leading-none rounded-chip outline-none ${selected?.has(card) ? "ring-2 ring-accent" : ""} focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-20 disabled:pointer-events-none hover:brightness-125`}
            >
              <CardChip card={card} size={size} />
            </button>
          );
        }),
      )}
    </div>
  );
}

/** Progress of an in-browser re-solve toward its target exploitability. */
export function SolveProgressBar({
  street,
  iteration,
  pctPot,
  target,
  detail,
  onFinish,
}: {
  street: string;
  iteration: number;
  pctPot: number | null;
  target: number;
  /** what's running (threads, memory, tree); defaults to the target */
  detail?: string;
  /** stop now and show the solution so far */
  onFinish?: () => void;
}) {
  // Exploitability falls roughly like 1/t; show progress on a log scale
  // from 20% pot down to the target.
  // Readings can hit 0 (or a hair below from float rounding): treat as done.
  const frac =
    pctPot === null
      ? 0
      : pctPot <= target
        ? 1
        : Math.min(
            1,
            Math.max(0, Math.log(20 / pctPot) / Math.log(20 / target)),
          );
  return (
    <div className="min-w-[240px] max-w-[440px]">
      <div className="flex items-baseline justify-between gap-3 leading-4">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
          Solving {street}
        </span>
        <span className="font-mono text-[11px] text-ink-2 tabular-nums">
          it {iteration}
          {pctPot !== null && ` · ${pctPot.toFixed(2)}% pot`}
        </span>
      </div>
      <div className="mt-1.5 h-1 rounded-full bg-surface-1 overflow-hidden">
        <div
          className="h-full bg-accent transition-[width] duration-300"
          style={{ width: `${frac * 100}%` }}
        />
      </div>
      {/* One line, so the slot never grows; the full text is on hover. */}
      <p
        className="mt-1.5 text-[11px] leading-4 text-ink-3 truncate"
        title={`${detail ?? "Re-solving in your browser"} · stops at ${target}% pot exploitability`}
      >
        {detail ?? "Re-solving in your browser"} · stops at {target}% pot
      </p>
      {onFinish && (
        <button
          type="button"
          onClick={onFinish}
          className="mt-1 font-mono text-[10px] leading-4 uppercase tracking-[0.12em] text-accent hover:underline outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-chip px-1 -mx-1"
        >
          Stop &amp; show current solution
        </button>
      )}
    </div>
  );
}

/* ---------- equity distribution chart ---------- */

export interface EquitySeries {
  name: string;
  color: string;
  curve: EquityCurve;
  /** range summary beside the chart (rangeStats) */
  stats?: RangeStats;
  /** "OOP" / "IP" */
  role?: string;
}

const EQ_W = 360;
const EQ_H = 150;
const EQ_PAD = { l: 30, r: 8, t: 8, b: 18 };

/**
 * The curve as steps: each hand holds its equity across its share of the
 * range, starting from the weakest at x = 0. (Joining points instead would
 * start a range of a few heavy hands mid-chart.)
 */
function stepPath(
  curve: EquityCurve,
  sx: (x: number) => number,
  sy: (y: number) => number,
): string {
  const p = curve.points;
  if (!p.length) return "";
  let d = `M${sx(0)},${sy(p[0].y)}`;
  let prevY = p[0].y;
  for (const pt of p) {
    if (pt.y !== prevY) d += `V${sy(pt.y)}`;
    d += `H${sx(pt.x)}`;
    prevY = pt.y;
  }
  return d;
}

/**
 * Two equity distribution curves (one per player): each range's hands sorted
 * weakest (left) to strongest (right), x = share of range, y = equity vs the
 * other range. Higher curve = range advantage; a higher right end = nuts
 * advantage. The crosshair tooltip names each player's hand at that point.
 */
export function EquityChart({ series }: { series: EquitySeries[] }) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const iw = EQ_W - EQ_PAD.l - EQ_PAD.r;
  const ih = EQ_H - EQ_PAD.t - EQ_PAD.b;
  const sx = (x: number) => EQ_PAD.l + x * iw;
  const sy = (y: number) => EQ_PAD.t + (1 - y) * ih;
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

  return (
    <div className="px-3 pt-2 pb-3 flex flex-col gap-2">
      <div>
        <div className="relative">
          <svg
            viewBox={`0 0 ${EQ_W} ${EQ_H}`}
            className="w-full h-auto select-none"
            role="img"
            aria-label={`Equity distribution. ${series
              .map(
                (s) =>
                  `${s.name}: average ${pct(s.curve.avg)}, ${pct(s.curve.nuts)} of range above 80%`,
              )
              .join("; ")}.`}
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const x = ((e.clientX - r.left) / r.width) * EQ_W;
              setHoverX(Math.min(1, Math.max(0, (x - EQ_PAD.l) / iw)));
            }}
            onMouseLeave={() => setHoverX(null)}
          >
            {/* recessive grid + axes */}
            {[0, 0.25, 0.5, 0.75, 1].map((y) => (
              <g key={y}>
                <line
                  x1={EQ_PAD.l}
                  x2={EQ_W - EQ_PAD.r}
                  y1={sy(y)}
                  y2={sy(y)}
                  stroke="var(--color-line)"
                  strokeDasharray={y === 0.5 ? "3 3" : undefined}
                />
                <text
                  x={EQ_PAD.l - 4}
                  y={sy(y) + 3}
                  textAnchor="end"
                  fontSize="8"
                  fill="var(--color-ink-3)"
                >
                  {y * 100}%
                </text>
              </g>
            ))}
            {[0, 0.5, 1].map((x) => (
              <text
                key={x}
                x={sx(x)}
                y={EQ_H - 5}
                textAnchor={x === 0 ? "start" : x === 1 ? "end" : "middle"}
                fontSize="8"
                fill="var(--color-ink-3)"
              >
                {x === 0 ? "weakest" : x === 1 ? "strongest" : "50% of range"}
              </text>
            ))}
            {series.map((s) => (
              <path
                key={s.name}
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeLinejoin="round"
                d={stepPath(s.curve, sx, sy)}
              />
            ))}
            {hoverX !== null && (
              <g>
                <line
                  x1={sx(hoverX)}
                  x2={sx(hoverX)}
                  y1={EQ_PAD.t}
                  y2={EQ_PAD.t + ih}
                  stroke="var(--color-ink-3)"
                />
                {series.map((s) => {
                  const pt = pointAt(s.curve, hoverX);
                  return pt ? (
                    <circle
                      key={s.name}
                      cx={sx(pt.x)}
                      cy={sy(pt.y)}
                      r="3.5"
                      fill={s.color}
                      stroke="var(--color-surface-1)"
                      strokeWidth="2"
                    />
                  ) : null;
                })}
              </g>
            )}
          </svg>
          {hoverX !== null && (
            <div
              className="pointer-events-none absolute top-1 rounded-chip border border-line-strong bg-surface-2 px-2 py-1 text-[11px] shadow-lg"
              style={
                // anchor to the crosshair, which sits inside the plot padding
                hoverX > 0.6
                  ? { right: `${(1 - sx(hoverX) / EQ_W) * 100}%` }
                  : { left: `${(sx(hoverX) / EQ_W) * 100}%` }
              }
            >
              <div className="text-ink-3 font-mono">
                stronger than {(hoverX * 100).toFixed(0)}% of range
              </div>
              {series.map((s) => (
                <div key={s.name} className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="w-2 h-0.5"
                    style={{ background: s.color }}
                  />
                  <span className="text-ink">{s.name}</span>
                  {(() => {
                    const pt = pointAt(s.curve, hoverX);
                    return pt ? (
                      <>
                        <span className="font-mono font-semibold text-ink">
                          {prettyHand(pt.hand)}
                        </span>
                        <span className="font-mono tabular-nums text-ink-2">
                          {pct(pt.y)}
                        </span>
                      </>
                    ) : null;
                  })()}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <RangeStatsTable series={series} />
    </div>
  );
}

/**
 * EV, equity, EQR, nut share and combos per player, as solvers show them
 * under the equity chart; the column heads double as the chart's legend.
 * EV and EQR need per-hand EVs: browser-solved streets have them, and so
 * does any point where only an all-in call is left. Library flops store
 * strategies only, so elsewhere on them those show a dash.
 */
function RangeStatsTable({ series }: { series: EquitySeries[] }) {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const dash = <span className="text-ink-3">—</span>;
  const combos = (n: number) =>
    n >= 10 ? n.toFixed(0) : n >= 0.1 ? n.toFixed(1) : n > 0 ? "<0.1" : "0";
  const rows: [string, string, (s: EquitySeries) => ReactNode][] = [
    [
      "EV",
      "Expected share of the current pot",
      (s) => (s.stats?.ev !== undefined ? `${s.stats.ev.toFixed(2)} bb` : dash),
    ],
    [
      "Equity",
      "Average equity vs the other range",
      (s) => pct(s.stats?.equity ?? s.curve.avg),
    ],
    [
      "EQR",
      "Equity realization: EV / (equity × pot)",
      (s) =>
        s.stats?.eqr !== undefined && Number.isFinite(s.stats.eqr)
          ? `${(s.stats.eqr * 100).toFixed(0)}%`
          : dash,
    ],
    ["Nuts", "Share of the range with 80%+ equity", (s) => pct(s.curve.nuts)],
    [
      "Combos",
      "Weighted combos in the range here",
      (s) => (s.stats ? combos(s.stats.combos) : dash),
    ],
  ];
  const noEv = series.some((s) => s.stats?.ev === undefined);
  return (
    <div>
      <table
        className="w-full text-[11px] font-mono tabular-nums"
        aria-label="Range stats"
      >
        <thead>
          <tr>
            <th className="sr-only">Stat</th>
            {series.map((s) => (
              <th
                key={s.name}
                scope="col"
                className="pb-1.5 text-right font-semibold text-ink"
              >
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="w-3 h-0.5 rounded-full"
                    style={{ background: s.color }}
                  />
                  {s.name}
                  {s.role && (
                    <span className="font-normal text-ink-3">{s.role}</span>
                  )}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, hint, cell]) => (
            <tr key={label} className="border-t border-line">
              <th
                scope="row"
                title={hint}
                className="py-1 pr-2 text-left font-sans font-normal text-ink-3"
              >
                {label}
              </th>
              {series.map((s) => (
                <td key={s.name} className="py-1 text-right text-ink w-[38%]">
                  {cell(s)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {noEv && (
        <p className="mt-1.5 text-[10px] leading-snug text-ink-3">
          No EV here: precomputed flops store strategies only. EVs show on turns
          and rivers (solved in your browser), on flops you solve, and once a
          player is all-in.
        </p>
      )}
    </div>
  );
}

/** "8s5s" -> "8♠5♠" (glyphs from the shared SUIT table). */
function prettyHand(h: string): string {
  return h.replace(
    /([2-9TJQKA])([shdc])/g,
    (_, r: string, su: string) => r + (SUIT[su]?.glyph ?? su),
  );
}
