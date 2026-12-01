"use client";

/**
 * Horizontal line of player cards for the study pages: one card per action
 * taken so far, then the player to act with their options (frequency and
 * color per action). Clicking an earlier card rewinds the line to it.
 *
 * Action names are ink text next to a coloured swatch: some action colours
 * are under 4.5:1 as text on panels (docs/design/04-design-tokens.md).
 */

export interface StripOption {
  token: string;
  label: string;
  /** solved frequency for the range at this node, 0..1 */
  freq: number;
  color: string;
}

export interface StripCard {
  /** e.g. "BTN" */
  title: string;
  /** action taken, e.g. "Raise 2.5" */
  taken?: string;
  takenColor?: string;
  /** board cards rendered as a street divider instead of a player */
  board?: string[];
}

const SUIT: Record<string, { glyph: string; cls: string; name: string }> = {
  s: { glyph: "♠", cls: "text-ink", name: "spades" },
  h: { glyph: "♥", cls: "text-red-400", name: "hearts" },
  d: { glyph: "♦", cls: "text-sky-400", name: "diamonds" },
  c: { glyph: "♣", cls: "text-emerald-400", name: "clubs" },
};

export function CardChip({
  card,
  size = "md",
}: {
  card: string;
  size?: "sm" | "md";
}) {
  const s = SUIT[card[1]];
  return (
    <span
      role="img"
      aria-label={`${card[0]} of ${s?.name ?? card[1]}`}
      className={`inline-flex items-center justify-center rounded-chip bg-surface-2 border border-line-strong font-bold ${
        size === "sm" ? "w-6 h-8 text-xs" : "w-8 h-11 text-sm"
      } ${s?.cls ?? ""}`}
    >
      <span className="flex flex-col items-center leading-none" aria-hidden>
        <span>{card[0]}</span>
        <span className="text-[0.8em]">{s?.glyph}</span>
      </span>
    </span>
  );
}

function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="w-2 h-2 shrink-0 rounded-[2px]"
      style={{ background: color }}
    />
  );
}

export default function ActionStrip({
  cards,
  current,
  options,
  onPick,
  onRewind,
}: {
  cards: StripCard[];
  /** the player to act; omit when the line has ended */
  current?: { title: string; sub?: string };
  options: StripOption[];
  onPick: (token: string) => void;
  /** rewind so that the line ends just before cards[index] */
  onRewind: (index: number) => void;
}) {
  return (
    <ol
      className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1"
      aria-label="Action line"
    >
      {cards.map((c, i) =>
        c.board ? (
          <li
            key={`board-${c.title}-${i}`}
            className="shrink-0 flex flex-col justify-center gap-1 px-2 rounded-card bg-surface-1 border border-line"
          >
            <span className="text-[11px] uppercase tracking-wider text-ink-3">
              {c.title}
            </span>
            <span className="flex gap-1">
              {c.board.map((card) => (
                <CardChip key={card} card={card} size="sm" />
              ))}
            </span>
          </li>
        ) : (
          <li key={`${c.title}-${i}`} className="shrink-0">
            <button
              type="button"
              onClick={() => onRewind(i)}
              aria-label={`${c.title} ${c.taken ?? ""}. Go back to this decision`}
              className="w-[92px] h-full text-left rounded-card bg-surface-1 border border-line hover:border-line-strong px-2.5 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <div className="text-sm font-semibold text-ink">{c.title}</div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-medium text-ink-2 truncate">
                {c.takenColor && <Swatch color={c.takenColor} />}
                <span className="truncate">{c.taken}</span>
              </div>
            </button>
          </li>
        ),
      )}

      {current && (
        <li
          aria-label={`${current.title} to act`}
          className="shrink-0 min-w-[168px] rounded-card bg-surface-1 border-2 border-accent/70 px-2.5 py-2"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm font-semibold text-ink">
              {current.title}
            </span>
            {current.sub && (
              <span className="text-[11px] text-ink-3">{current.sub}</span>
            )}
          </div>
          <div className="mt-1.5 flex flex-col gap-0.5">
            {options.map((o) => (
              <button
                key={o.token}
                type="button"
                onClick={() => onPick(o.token)}
                className="group flex items-center justify-between gap-3 rounded-chip px-1.5 py-1 hover:bg-surface-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Swatch color={o.color} />
                  {o.label}
                </span>
                <span className="text-[11px] font-mono tabular-nums text-ink-2 group-hover:text-ink">
                  {(o.freq * 100).toFixed(1)}%
                </span>
              </button>
            ))}
          </div>
        </li>
      )}
    </ol>
  );
}
