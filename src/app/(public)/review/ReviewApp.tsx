"use client";

/**
 * Hand reviewer, first part: import PokerStars cash hand histories (paste
 * or files), kept in this browser only, and a results graph in bb with the
 * showdown / non-showdown split. Importing the same hands again never
 * duplicates them.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { CardChip, Label, Panel, Stat } from "@/components/study/terminal";
import {
  type PreflopTree,
  actionLabels,
  describeLine,
  loadPreflopTree,
} from "@/lib/gto/preflop";
import {
  type PreflopReview,
  reviewPreflop,
  reviewTotals,
} from "@/lib/review/preflop-review";
import { type ParsedHand, parsePokerStars } from "@/lib/review/pokerstars";
import { type Results, results } from "@/lib/review/results";
import { allHands, clearHands, importHands } from "@/lib/review/store";

/** Validated against the dark surface (dataviz validator, all checks pass). */
const SERIES = [
  { key: "total", name: "Total", color: "#2fae9e" },
  { key: "showdown", name: "Showdown", color: "#3987e5" },
  { key: "nonShowdown", name: "Non-showdown", color: "#dc6462" },
] as const;

const W = 720;
const H = 260;
const PAD = { l: 44, r: 96, t: 12, b: 24 };

function ResultsChart({ r }: { r: Results }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = r.points;
  const vals = pts.flatMap((p) => [p.total, p.showdown, p.nonShowdown]);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  const span = hi - lo || 1;
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const nMax = Math.max(1, pts[pts.length - 1].n);
  const sx = (n: number) => PAD.l + (n / nMax) * iw;
  const sy = (v: number) => PAD.t + (1 - (v - lo) / span) * ih;
  // The zero line plus the extremes.
  const ticks = [...new Set([Math.round(lo), 0, Math.round(hi)])];
  const last = pts[pts.length - 1];
  const hp = hover === null ? null : pts[hover];

  return (
    <div className="px-3 pb-3 max-w-[880px]">
      <div className="flex flex-wrap gap-x-4 gap-y-1 py-2" aria-hidden>
        {SERIES.map((s) => (
          <span
            key={s.key}
            className="flex items-center gap-1.5 text-[11px] text-ink-2"
          >
            <span
              className="w-3 h-0.5 rounded-full"
              style={{ background: s.color }}
            />
            {s.name}
          </span>
        ))}
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-auto select-none"
          role="img"
          aria-label={`Winnings over ${r.hands} hands: total ${r.net} bb, showdown ${r.showdown} bb, non-showdown ${r.nonShowdown} bb.`}
          onMouseMove={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            const x = ((e.clientX - b.left) / b.width) * W;
            const n = Math.round(((x - PAD.l) / iw) * nMax);
            setHover(Math.max(0, Math.min(pts.length - 1, n)));
          }}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map((v) => (
            <g key={v}>
              <line
                x1={PAD.l}
                x2={W - PAD.r}
                y1={sy(v)}
                y2={sy(v)}
                stroke="var(--color-line)"
                strokeDasharray={v === 0 ? undefined : "3 3"}
              />
              <text
                x={PAD.l - 6}
                y={sy(v) + 3}
                textAnchor="end"
                fontSize="10"
                fill="var(--color-ink-3)"
              >
                {v} bb
              </text>
            </g>
          ))}
          <text x={PAD.l} y={H - 6} fontSize="10" fill="var(--color-ink-3)">
            0
          </text>
          <text
            x={W - PAD.r}
            y={H - 6}
            textAnchor="end"
            fontSize="10"
            fill="var(--color-ink-3)"
          >
            {nMax} hands
          </text>
          {SERIES.map((s) => (
            <polyline
              key={s.key}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeLinejoin="round"
              points={pts.map((p) => `${sx(p.n)},${sy(p[s.key])}`).join(" ")}
            />
          ))}
          {/* direct labels at the line ends (text in ink, swatch carries identity) */}
          {SERIES.map((s) => (
            <g key={s.key}>
              <circle
                cx={sx(last.n)}
                cy={sy(last[s.key])}
                r="4"
                fill={s.color}
                stroke="var(--color-surface-1)"
                strokeWidth="2"
              />
              <text
                x={sx(last.n) + 8}
                y={sy(last[s.key]) + 3}
                fontSize="10"
                fill="var(--color-ink-2)"
              >
                {s.name} {last[s.key].toFixed(1)}
              </text>
            </g>
          ))}
          {hp && (
            <g>
              <line
                x1={sx(hp.n)}
                x2={sx(hp.n)}
                y1={PAD.t}
                y2={PAD.t + ih}
                stroke="var(--color-ink-3)"
              />
              {SERIES.map((s) => (
                <circle
                  key={s.key}
                  cx={sx(hp.n)}
                  cy={sy(hp[s.key])}
                  r="4"
                  fill={s.color}
                  stroke="var(--color-surface-1)"
                  strokeWidth="2"
                />
              ))}
            </g>
          )}
        </svg>
        {hp && (
          <div
            className="pointer-events-none absolute top-1 rounded-chip border border-line-strong bg-surface-2 px-2 py-1 text-[11px] shadow-lg"
            style={
              sx(hp.n) / W > 0.6
                ? { right: `${(1 - sx(hp.n) / W) * 100}%` }
                : { left: `${(sx(hp.n) / W) * 100}%` }
            }
          >
            <div className="text-ink-3 font-mono">hand {hp.n}</div>
            {SERIES.map((s) => (
              <div key={s.key} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="w-2 h-0.5"
                  style={{ background: s.color }}
                />
                <span className="text-ink">{s.name}</span>
                <span className="ml-auto font-mono tabular-nums text-ink-2">
                  {hp[s.key].toFixed(2)} bb
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const VERDICT_CLS = {
  best: "text-accent",
  ok: "text-ink",
  mistake: "text-[#ff7a8a]",
} as const;

/** The hero's preflop decisions in a hand, graded. */
function PreflopVerdict({
  tree,
  review,
}: {
  tree: PreflopTree | null;
  review: PreflopReview | undefined;
}) {
  if (!tree || !review) return <span className="text-ink-3">—</span>;
  if (!review.decisions.length)
    return (
      <span className="text-ink-3" title={review.stopped ?? undefined}>
        {review.stopped ? "not in the solved tree" : "—"}
      </span>
    );
  return (
    <span className="flex flex-col">
      {review.decisions.map((d) => {
        const labels = actionLabels(tree, d.tokens, d.node);
        const g = d.grade;
        const text =
          g.verdict === "best"
            ? "Best"
            : g.verdict === "ok"
              ? "In the mix"
              : "Mistake";
        return (
          <span
            key={d.tokens.join(" ")}
            title={`${labels[d.action]}${d.approx ? " (nearest solved size)" : ""}: the solver plays this hand that way ${(g.freq * 100).toFixed(0)}% of the time${review.offStack ? ". Stacks differ from the solved 100bb." : ""}`}
          >
            <span className={VERDICT_CLS[g.verdict]}>{text}</span>
            {g.evLoss !== undefined && g.evLoss >= 0.005 && (
              <span className="text-ink-2"> · −{g.evLoss.toFixed(2)} bb</span>
            )}
            {g.verdict !== "best" && (
              <span className="text-ink-3">
                {" "}
                · prefers {labels[g.best].replace(/\s*\(.*\)$/, "")}
              </span>
            )}
            {d.approx && <span className="text-ink-3"> · approx</span>}
            <a
              href={`/study?line=${encodeURIComponent(d.tokens.join(" "))}`}
              className="ml-1 text-accent hover:underline"
            >
              study
            </a>
          </span>
        );
      })}
    </span>
  );
}

export default function ReviewApp() {
  const [hands, setHands] = useState<ParsedHand[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [report, setReport] = useState<string | null>(null);

  const reload = useCallback(() => {
    allHands()
      .then(setHands)
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);

  const doImport = useCallback(
    async (input: string) => {
      const { hands: parsed, skipped } = parsePokerStars(input);
      try {
        const { added, duplicates } = await importHands(parsed);
        const reasons = new Map<string, number>();
        for (const s of skipped)
          reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
        setReport(
          [
            `${added} new hand${added === 1 ? "" : "s"}`,
            duplicates ? `${duplicates} already imported` : null,
            ...[...reasons].map(([r, n]) => `${n} skipped (${r})`),
          ]
            .filter(Boolean)
            .join(" · "),
        );
        setText("");
        reload();
      } catch (e) {
        setError(String(e));
      }
    },
    [reload],
  );

  const r = useMemo(() => (hands ? results(hands) : null), [hands]);

  // Preflop decisions graded against the solved strategy.
  const [tree, setTree] = useState<PreflopTree | null>(null);
  useEffect(() => {
    loadPreflopTree()
      .then(setTree)
      .catch(() => setTree(null));
  }, []);
  const reviews = useMemo(() => {
    const m = new Map<string, PreflopReview>();
    if (tree && hands)
      for (const h of hands) m.set(h.key, reviewPreflop(tree, h));
    return m;
  }, [tree, hands]);
  const totals = useMemo(() => reviewTotals([...reviews.values()]), [reviews]);

  return (
    <div className="flex flex-col min-h-[calc(100vh-var(--header-h))]">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 border-b border-line bg-surface-1">
        <div className="flex flex-col leading-tight">
          <span className="text-[15px] font-semibold text-ink">
            Hand reviewer
          </span>
          <Label>PokerStars cash · stored in this browser only</Label>
        </div>
        {r && (
          <>
            <Stat label="Hands" value={r.hands} />
            <Stat label="Won" value={`${r.net.toFixed(1)} bb`} />
            <Stat label="bb/100" value={r.bb100.toFixed(1)} />
            <Stat label="Showdown" value={`${r.showdown.toFixed(1)} bb`} />
            <Stat
              label="Non-showdown"
              value={`${r.nonShowdown.toFixed(1)} bb`}
            />
            {totals.decisions > 0 && (
              <>
                <Stat
                  label="Preflop mistakes"
                  value={`${totals.mistakes} / ${totals.decisions}`}
                  title="Your preflop decisions the solved strategy takes under 15% of the time"
                />
                <Stat
                  label="Preflop EV lost"
                  value={`${totals.evLost.toFixed(2)} bb`}
                  title="bb lost against the solver's own play of your hands, preflop"
                />
              </>
            )}
          </>
        )}
      </div>
      {error && <p className="px-4 py-2 text-[12px] text-warn">{error}</p>}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-[minmax(320px,420px)_1fr] gap-px bg-line">
        <Panel title="Import">
          <div className="p-3 flex flex-col gap-2">
            <textarea
              aria-label="Paste hand histories"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste PokerStars hand histories…"
              className="h-40 w-full resize-y rounded-chip border border-line-strong bg-surface-0 p-2 font-mono text-[11px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!text.trim()}
                onClick={() => doImport(text)}
                className="h-8 px-3 rounded-chip bg-accent text-surface-0 text-[13px] font-semibold disabled:opacity-40 outline-none focus-visible:ring-2 focus-visible:ring-ink"
              >
                Import pasted
              </button>
              <label className="h-8 px-3 inline-flex items-center rounded-chip border border-line-strong text-[13px] text-ink-2 hover:text-ink cursor-pointer focus-within:ring-2 focus-within:ring-accent">
                Import files…
                <input
                  type="file"
                  accept=".txt,text/plain"
                  multiple
                  className="sr-only"
                  onChange={async (e) => {
                    const files = [...(e.target.files ?? [])];
                    const texts = await Promise.all(files.map((f) => f.text()));
                    await doImport(texts.join("\n\n"));
                    e.target.value = "";
                  }}
                />
              </label>
              {!!hands?.length && (
                <button
                  type="button"
                  onClick={async () => {
                    await clearHands();
                    setReport("Cleared all hands from this browser.");
                    reload();
                  }}
                  className="ml-auto h-8 px-3 rounded-chip border border-line-strong text-[12px] text-ink-3 hover:text-ink"
                >
                  Clear all
                </button>
              )}
            </div>
            {report && (
              <output className="text-[12px] text-ink-2">{report}</output>
            )}
            <p className="text-[11px] text-ink-3">
              Each hand is keyed by its hand number, so importing the same file
              twice, or overlapping exports, never adds a hand twice. Hands
              never leave this browser.
            </p>
          </div>
        </Panel>
        <div className="flex flex-col gap-px bg-line min-w-0">
          <Panel
            title="Results"
            right={r?.hands ? "bb, cumulative" : undefined}
          >
            {r?.hands ? (
              <ResultsChart r={r} />
            ) : (
              <p className="p-4 text-[12px] text-ink-3">
                Import hands to see your results graph.
              </p>
            )}
          </Panel>
          {!!hands?.length && (
            <Panel
              title="Hands"
              right={`latest ${Math.min(50, hands.length)} of ${hands.length}`}
            >
              <div className="overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="text-left text-ink-3">
                      <th className="px-3 py-1 font-normal">Date</th>
                      <th className="px-2 py-1 font-normal">Pos</th>
                      <th className="px-2 py-1 font-normal">Hand</th>
                      <th className="px-2 py-1 font-normal">Preflop</th>
                      <th className="px-2 py-1 font-normal">Preflop review</th>
                      <th className="px-2 py-1 font-normal">Board</th>
                      <th className="px-3 py-1 font-normal text-right">Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hands
                      .slice(-50)
                      .reverse()
                      .map((h) => (
                        <tr key={h.key} className="border-t border-line">
                          <td className="px-3 py-1 font-mono text-ink-3 whitespace-nowrap">
                            {h.date}
                          </td>
                          <td className="px-2 py-1 text-ink">{h.heroPos}</td>
                          <td className="px-2 py-1">
                            <span className="inline-flex gap-0.5">
                              <CardChip
                                card={h.heroCards.slice(0, 2)}
                                size="sm"
                              />
                              <CardChip
                                card={h.heroCards.slice(2, 4)}
                                size="sm"
                              />
                            </span>
                          </td>
                          <td className="px-2 py-1 text-ink-2">
                            {describeLine(h.preflop)}
                          </td>
                          <td className="px-2 py-1">
                            <PreflopVerdict
                              tree={tree}
                              review={reviews.get(h.key)}
                            />
                          </td>
                          <td className="px-2 py-1 font-mono text-ink-2">
                            {h.board || "—"}
                          </td>
                          <td className="px-3 py-1 text-right font-mono tabular-nums text-ink">
                            {h.net > 0 ? "+" : ""}
                            {h.net.toFixed(2)} bb{h.showdown ? " · SD" : ""}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}
