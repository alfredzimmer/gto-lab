"use client";

/**
 * Preflop trainer: a spot and a hand from the solved 6-max strategy; pick
 * an action and see how the solution plays that hand, then the whole range.
 * Keys: 1-4 answer, Space / Enter next hand.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CardChip,
  Label,
  Panel,
  RangeGrid,
  Stat,
  Swatch,
  useFocusCell,
} from "@/components/study/terminal";
import {
  type PreflopTree,
  actionColors,
  actionLabels,
  actionNames,
  contributions,
  describeLine,
  fmt,
  loadPreflopTree,
  preflopGrid,
  reachAlong,
} from "@/lib/gto/preflop";
import {
  type Deal,
  EMPTY_SCORE,
  type Grade,
  SPOT_KINDS,
  type SpotKind,
  addToScore,
  deal,
  grade,
  trainerSpots,
} from "@/lib/gto/trainer";

const VERDICT: Record<Grade["verdict"], { text: string; cls: string }> = {
  best: { text: "Best", cls: "text-accent" },
  ok: { text: "In the mix", cls: "text-ink" },
  mistake: { text: "Mistake", cls: "text-[#ff7a8a]" },
};

function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`h-7 px-2.5 rounded-chip border text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        on
          ? "border-accent text-ink bg-surface-2"
          : "border-line-strong text-ink-2 hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

export default function TrainerApp() {
  const [tree, setTree] = useState<PreflopTree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kinds, setKinds] = useState<SpotKind[]>([]);
  const [positions, setPositions] = useState<string[]>([]);
  const [hand, setHand] = useState<Deal | null>(null);
  const [answer, setAnswer] = useState<{ action: string; g: Grade } | null>(
    null,
  );
  const [score, setScore] = useState(EMPTY_SCORE);
  const focus = useFocusCell();

  useEffect(() => {
    loadPreflopTree()
      .then(setTree)
      .catch((e) => setError(String(e)));
  }, []);
  const spots = useMemo(() => (tree ? trainerSpots(tree) : []), [tree]);

  const next = useCallback(() => {
    if (!tree) return;
    setHand(deal(tree, spots, Math.random, kinds, positions));
    setAnswer(null);
  }, [tree, spots, kinds, positions]);
  useEffect(() => {
    next();
  }, [next]);

  const choose = useCallback(
    (action: string) => {
      if (!hand || answer) return;
      const g = grade(hand.spot.node, hand.cls, action);
      setAnswer({ action, g });
      setScore((s) => addToScore(s, g.verdict, g.evLoss ?? 0));
    },
    [hand, answer],
  );

  // 1-4 answer, Space / Enter next.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!hand) return;
      const k = Number(e.key);
      if (!answer && k >= 1 && k <= hand.spot.node.actions.length) {
        e.preventDefault();
        choose(hand.spot.node.actions[k - 1]);
      } else if (answer && (e.key === " " || e.key === "Enter")) {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hand, answer, choose, next]);

  if (error)
    return <p className="p-6 text-[13px] text-warn">Couldn't load: {error}</p>;
  if (!tree) return <p className="p-6 text-[13px] text-ink-3">Loading…</p>;

  const node = hand?.spot.node;
  const tokens = hand?.spot.tokens ?? [];
  const contrib = contributions(tree, tokens);
  const pot = Object.values(contrib).reduce((s, v) => s + v, 0);
  const labels = node ? actionLabels(tree, tokens, node) : {};
  const names = node ? actionNames(tokens, node) : {};
  const colors = node ? actionColors(node) : {};
  const label = node ? tree.data.classes[hand.cls] : "";

  const toggle = <T,>(list: T[], v: T) =>
    list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
  const pctOf = (n: number) =>
    score.hands ? `${((100 * n) / score.hands).toFixed(0)}%` : "—";

  let grid = null;
  if (node && answer) {
    const reach = reachAlong(tree, tokens);
    const g = preflopGrid(tree, tokens, node, reach);
    grid = (
      <RangeGrid
        cells={g.cells.map((c, i) => ({
          label: c.label,
          weight: reach[node.position][i],
          probs: c.probs,
          combos: [],
        }))}
        actions={node.actions.map((a) => ({
          token: a,
          name: names[a],
          color: colors[a],
        }))}
        focus={focus.focus ?? label}
        pinned={label}
        onHover={focus.setHover}
        onPin={() => {}}
      />
    );
  }

  return (
    <div className="flex flex-col min-h-[calc(100vh-var(--header-h))]">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 border-b border-line bg-surface-1">
        <div className="flex flex-col leading-tight">
          <span className="text-[15px] font-semibold text-ink">
            Preflop trainer
          </span>
          <Label>6-max · 100bb · graded by the solver</Label>
        </div>
        <Stat label="Hands" value={score.hands} />
        <Stat label="Best" value={pctOf(score.best)} />
        <Stat label="In the mix" value={pctOf(score.ok)} />
        <Stat label="Mistakes" value={pctOf(score.mistakes)} />
        <Stat label="Streak" value={score.streak} />
        <Stat
          label="EV lost"
          value={`${score.evLost.toFixed(2)} bb`}
          title="Total bb lost against the solver's own play of each hand"
        />
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {SPOT_KINDS.map((k) => (
            <Chip
              key={k.id}
              on={kinds.includes(k.id)}
              onClick={() => setKinds((ks) => toggle(ks, k.id))}
            >
              {k.label}
            </Chip>
          ))}
          <span className="w-px h-5 bg-line mx-1" aria-hidden />
          {tree.data.positions.map((p) => (
            <Chip
              key={p}
              on={positions.includes(p)}
              onClick={() => setPositions((ps) => toggle(ps, p))}
            >
              {p}
            </Chip>
          ))}
        </div>
      </div>

      {!hand || !node ? (
        <p className="p-6 text-[13px] text-ink-3">
          No solved spots match these filters — clear one.
        </p>
      ) : (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-[minmax(320px,440px)_1fr] gap-px bg-line">
          <Panel
            title={`${node.position} to act`}
            right={`pot ${fmt(pot)} bb · ${fmt(tree.data.stack - (contrib[node.position] ?? 0))} bb behind`}
          >
            <div className="p-4 flex flex-col gap-4">
              <p className="text-[13px] text-ink-2">{describeLine(tokens)}</p>
              <div className="flex items-center gap-2">
                <CardChip card={hand.combo.slice(0, 2)} />
                <CardChip card={hand.combo.slice(2, 4)} />
                <span className="ml-2 font-mono text-[13px] text-ink-3">
                  {label}
                </span>
              </div>
              <fieldset className="flex flex-col gap-1.5">
                <legend className="sr-only">Your action</legend>
                {node.actions.map((a, i) => {
                  const chosen = answer?.action === a;
                  return (
                    <button
                      key={a}
                      type="button"
                      disabled={!!answer}
                      onClick={() => choose(a)}
                      className={`relative h-10 px-3 flex items-center gap-2 rounded-chip border text-[13px] text-left overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                        chosen
                          ? "border-ink"
                          : "border-line-strong enabled:hover:border-ink-2"
                      }`}
                    >
                      {answer && (
                        <span
                          aria-hidden
                          className="absolute inset-y-0 left-0 opacity-25"
                          style={{
                            width: `${answer.g.mix[i] * 100}%`,
                            background: colors[a],
                          }}
                        />
                      )}
                      <span className="relative font-mono text-[11px] text-ink-3">
                        {i + 1}
                      </span>
                      <Swatch color={colors[a]} />
                      <span className="relative text-ink">{labels[a]}</span>
                      {answer && (
                        <span className="relative ml-auto flex gap-3 font-mono tabular-nums text-ink-2">
                          {answer.g.evs?.[i] != null && (
                            <span title="EV of this action for the hand (bb)">
                              {answer.g.evs[i]?.toFixed(2)} bb
                            </span>
                          )}
                          <span className="w-9 text-right">
                            {(answer.g.mix[i] * 100).toFixed(0)}%
                          </span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </fieldset>
              {answer ? (
                <output className="flex flex-col gap-2">
                  <p className="text-[13px]">
                    <span
                      className={`font-semibold ${VERDICT[answer.g.verdict].cls}`}
                    >
                      {VERDICT[answer.g.verdict].text}
                    </span>
                    <span className="text-ink-2">
                      {" "}
                      · the solver plays {label} this way{" "}
                      {(answer.g.freq * 100).toFixed(0)}% of the time
                      {answer.g.verdict !== "best" &&
                        `; it prefers ${labels[answer.g.best]}`}
                      {answer.g.evLoss !== undefined &&
                        answer.g.evLoss >= 0.005 &&
                        ` — you lose ${answer.g.evLoss.toFixed(2)} bb`}
                      .
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={next}
                    className="self-start h-8 px-3 rounded-chip bg-accent text-surface-0 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ink"
                  >
                    Next hand <span className="font-mono text-[11px]">␣</span>
                  </button>
                </output>
              ) : (
                <p className="text-[12px] text-ink-3">
                  Keys 1–{node.actions.length} answer; Space deals the next
                  hand.
                </p>
              )}
            </div>
          </Panel>
          <Panel
            title={answer ? `${node.position} range at this spot` : "Range"}
            right={answer ? "fill height = share of hand in range" : undefined}
          >
            {grid ? (
              <div className="p-3 h-[min(70vh,640px)]">{grid}</div>
            ) : (
              <p className="p-4 text-[12px] text-ink-3">
                Answer to see how the solver plays every hand here.
              </p>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
