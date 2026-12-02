"use client";

/**
 * Picking a flop, in two popups so the study line stays compact:
 * - BuildFlopDialog: choose three cards yourself.
 * - CommonFlopsDialog: a representative set of flop textures (the library's
 *   frequency-weighted subset, plus every flop precomputed for this pot),
 *   grouped by texture. Precomputed flops are marked: they load instantly,
 *   the rest are solved in the browser.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { canonicalize } from "@/lib/gto/flops";
import { boardCards } from "@/lib/gto/postflop";
import { CardChip, CardPicker } from "./terminal";

function Modal({
  title,
  sub,
  onClose,
  children,
  footer,
}: {
  title: string;
  sub?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  // Latest onClose without re-running the mount effect (which moves focus).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-surface-0/70 backdrop-blur-[2px] cursor-default"
      />
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        className="relative max-h-full flex flex-col bg-surface-1 border border-line-strong rounded-chip shadow-2xl outline-none"
      >
        <div className="flex items-start justify-between gap-6 px-5 pt-4 pb-3 border-b border-line">
          <div>
            <h2
              id={id}
              className="font-mono text-[11px] uppercase tracking-[0.14em] text-accent"
            >
              {title}
            </h2>
            {sub && (
              <p className="mt-1 text-[12px] text-ink-3 max-w-[460px]">{sub}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="font-mono text-[11px] text-ink-3 hover:text-ink px-1.5 rounded-chip outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Esc
          </button>
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="px-5 py-3 border-t border-line flex items-center justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

const primaryBtn =
  "font-mono text-[11px] uppercase tracking-[0.1em] px-3 py-1.5 rounded-chip bg-accent text-surface-0 font-semibold hover:brightness-110 disabled:opacity-35 disabled:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-ink";
const quietBtn =
  "font-mono text-[11px] uppercase tracking-[0.1em] px-3 py-1.5 rounded-chip border border-line-strong text-ink-2 hover:text-ink hover:bg-surface-2 disabled:opacity-35 disabled:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-accent";

export function BuildFlopDialog({
  onDeal,
  onClose,
  isInstant,
}: {
  onDeal: (cards: string[]) => void;
  onClose: () => void;
  /** whether a flop is precomputed for this pot */
  isInstant: (cards: string[]) => boolean;
}) {
  const [picks, setPicks] = useState<string[]>([]);
  const toggle = (c: string) =>
    setPicks((p) =>
      p.includes(c) ? p.filter((x) => x !== c) : p.length < 3 ? [...p, c] : p,
    );
  const full = picks.length === 3;
  return (
    <Modal
      title="Build a flop"
      sub="Pick three cards. Click a picked card again to remove it."
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[11px] text-ink-3">
            {full
              ? isInstant(picks)
                ? "Precomputed: loads instantly."
                : "Solved in your browser, usually in 1–3 minutes."
              : `${3 - picks.length} more card${picks.length === 2 ? "" : "s"}`}
          </span>
          <button
            type="button"
            className={quietBtn}
            disabled={!picks.length}
            onClick={() => setPicks([])}
          >
            Clear
          </button>
          <button
            type="button"
            className={primaryBtn}
            disabled={!full}
            onClick={() => onDeal(picks)}
          >
            Deal flop
          </button>
        </>
      }
    >
      <div className="flex items-center gap-2 mb-4">
        {["first", "second", "third"].map((slot, i) =>
          picks[i] ? (
            <button
              key={picks[i]}
              type="button"
              onClick={() => toggle(picks[i])}
              aria-label={`Remove ${picks[i]}`}
              className="rounded-chip outline-none focus-visible:ring-2 focus-visible:ring-accent hover:opacity-70"
            >
              <CardChip card={picks[i]} />
            </button>
          ) : (
            <span
              key={slot}
              className="inline-block w-9 h-11 rounded-chip border border-dashed border-line-strong"
            />
          ),
        )}
      </div>
      <div className="w-[460px]">
        <CardPicker
          dead={
            full
              ? new Set(allCards.filter((c) => !picks.includes(c)))
              : new Set()
          }
          selected={new Set(picks)}
          onPick={toggle}
        />
      </div>
    </Modal>
  );
}

const allCards = [..."AKQJT98765432"].flatMap((r) =>
  [..."shdc"].map((s) => r + s),
);

const RANKS = "AKQJT98765432";

/** Texture group of a flop: paired first (it dominates), then suits. */
function texture(cards: string[]): string {
  const ranks = new Set(cards.map((c) => c[0]));
  const suits = new Set(cards.map((c) => c[1]));
  if (ranks.size === 1) return "Trips";
  if (ranks.size === 2) return "Paired";
  if (suits.size === 1) return "Monotone";
  if (suits.size === 2) return "Two-tone";
  return "Rainbow";
}

const GROUPS = ["Rainbow", "Two-tone", "Monotone", "Paired", "Trips"];
const HIGH = (c: string) => RANKS.indexOf(c[0]);

/** Highest card first, the way flops are read. */
function sortCards(cards: string[]): string[] {
  return [...cards].sort((a, b) => HIGH(a) - HIGH(b));
}

export function CommonFlopsDialog({
  subset,
  failed,
  instant,
  onDeal,
  onClose,
}: {
  /** representative flops, null while loading */
  subset: string[] | null;
  /** the representative flops couldn't load (precomputed ones still show) */
  failed?: boolean;
  /** flops precomputed for this pot (any spelling) */
  instant: string[];
  onDeal: (cards: string[]) => void;
  onClose: () => void;
}) {
  const [onlyInstant, setOnlyInstant] = useState(false);
  const groups = useMemo(() => {
    const instantByCanon = new Map(
      instant.map((f) => [canonicalize(boardCards(f)).canon, f]),
    );
    const seen = new Set<string>();
    const all: { cards: string[]; instant: boolean }[] = [];
    for (const f of [...instant, ...(subset ?? [])]) {
      const canon = canonicalize(boardCards(f)).canon;
      if (seen.has(canon)) continue;
      seen.add(canon);
      all.push({
        cards: sortCards(boardCards(instantByCanon.get(canon) ?? f)),
        instant: instantByCanon.has(canon),
      });
    }
    return GROUPS.map((g) => ({
      name: g,
      flops: all
        .filter((f) => texture(f.cards) === g && (!onlyInstant || f.instant))
        .sort(
          (a, b) =>
            HIGH(a.cards[0]) - HIGH(b.cards[0]) ||
            HIGH(a.cards[1]) - HIGH(b.cards[1]) ||
            HIGH(a.cards[2]) - HIGH(b.cards[2]),
        ),
    })).filter((g) => g.flops.length);
  }, [subset, instant, onlyInstant]);

  return (
    <Modal
      title="Common flops"
      sub="A representative spread of flop textures, weighted by how often each comes up. Marked flops are precomputed for this pot and load instantly; the rest are solved in your browser."
      onClose={onClose}
    >
      <div className="w-[640px]">
        {instant.length > 0 && (
          <label className="flex items-center gap-2 mb-3 text-[12px] text-ink-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyInstant}
              onChange={(e) => setOnlyInstant(e.target.checked)}
              className="accent-[var(--color-accent)]"
            />
            Only precomputed ({instant.length})
          </label>
        )}
        {failed ? (
          <p className="mb-3 text-[12px] text-warn">
            Couldn&apos;t load the common flops; close and reopen to try again.
            Build a flop still works.
          </p>
        ) : (
          !subset && (
            <p className="mb-3 text-[12px] text-ink-3">Loading flops…</p>
          )
        )}
        {groups.map((g) => (
          <section key={g.name} className="mb-4 last:mb-0">
            <h3 className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-3 mb-1.5">
              {g.name} · {g.flops.length}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {g.flops.map((f) => (
                <button
                  key={f.cards.join("")}
                  type="button"
                  onClick={() => onDeal(f.cards)}
                  aria-label={`Flop ${f.cards.join(" ")}${f.instant ? ", precomputed" : ""}`}
                  className={`relative flex gap-0.5 rounded-chip p-1 outline-none focus-visible:ring-2 focus-visible:ring-accent hover:bg-surface-2 ${
                    f.instant ? "ring-1 ring-accent/50" : ""
                  }`}
                >
                  {f.cards.map((c) => (
                    <CardChip key={c} card={c} size="sm" />
                  ))}
                  {f.instant && (
                    <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-accent" />
                  )}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
