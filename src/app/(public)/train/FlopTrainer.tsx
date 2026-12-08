"use client";

/**
 * Flop mode: a decision on a library flop (BTN vs BB, precomputed) and a
 * hand from the range that reaches it, graded by the solution's
 * frequencies. Keys: 1-4 answer, Space / Enter next hand.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CardChip,
  Label,
  Panel,
  RangeGrid,
  Stat,
  Swatch,
} from "@/components/study/terminal";
import {
  type FlopDeal,
  dealFlop,
  describeFlopLine,
  flopSpots,
} from "@/lib/gto/flop-trainer";
import {
  type IndexedSolution,
  type PostflopIndexEntry,
  actionInfo,
  boardCards,
  classOf,
  fmt,
  loadIndex,
  loadSolution,
  postflopGrid,
  reachAlong,
  streetContrib,
} from "@/lib/gto/postflop";
import { EMPTY_SCORE, type Grade, addToScore, grade } from "@/lib/gto/trainer";
import { VERDICT } from "./shared";

export default function FlopTrainer({ mode }: { mode: React.ReactNode }) {
  const [index, setIndex] = useState<PostflopIndexEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sol, setSol] = useState<IndexedSolution | null>(null);
  const [hand, setHand] = useState<FlopDeal | null>(null);
  const [answer, setAnswer] = useState<{ action: string; g: Grade } | null>(
    null,
  );
  const [score, setScore] = useState(EMPTY_SCORE);

  useEffect(() => {
    loadIndex()
      .then(setIndex)
      .catch((e) => setError(String(e)));
  }, []);

  const next = useCallback(() => {
    if (!index?.length) return;
    const e = index[Math.floor(Math.random() * index.length)];
    loadSolution(e.spot, e.flop)
      .then((s) => {
        setSol(s);
        setHand(dealFlop(s, flopSpots(s)));
        setAnswer(null);
      })
      .catch((err) => setError(String(err)));
  }, [index]);
  useEffect(() => {
    next();
  }, [next]);

  const choose = useCallback(
    (action: string) => {
      if (!hand || answer) return;
      // Library nodes carry no EVs; grade by frequency only.
      const g = grade({ ...hand.spot.node, ev: undefined }, hand.hand, action);
      setAnswer({ action, g });
      setScore((s) => addToScore(s, g.verdict));
    },
    [hand, answer],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !hand) return;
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

  const grid = useMemo(() => {
    if (!sol || !hand || !answer) return null;
    const node = hand.spot.node;
    const g = postflopGrid(sol, node, reachAlong(sol, hand.spot.tokens));
    const info = actionInfo(sol, hand.spot.tokens, node);
    const label = classOf(sol.sol.hands[node.player][hand.hand]);
    return (
      <RangeGrid
        cells={g.cells.map((c) => ({
          label: c.label,
          weight: c.weight,
          probs: c.probs,
          combos: [],
        }))}
        actions={info.map((a) => ({
          token: a.token,
          name: a.name,
          color: a.color,
        }))}
        focus={label}
        pinned={label}
        onHover={() => {}}
        onPin={() => {}}
      />
    );
  }, [sol, hand, answer]);

  const pctOf = (n: number) =>
    score.hands ? `${((100 * n) / score.hands).toFixed(0)}%` : "—";

  const bar = (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 border-b border-line bg-surface-1">
      <div className="flex flex-col leading-tight">
        <span className="text-[15px] font-semibold text-ink">Flop trainer</span>
        <Label>BTN vs BB · library flops · graded by the solver</Label>
      </div>
      {mode}
      <Stat label="Hands" value={score.hands} />
      <Stat label="Best" value={pctOf(score.best)} />
      <Stat label="In the mix" value={pctOf(score.ok)} />
      <Stat label="Mistakes" value={pctOf(score.mistakes)} />
      <Stat label="Streak" value={score.streak} />
    </div>
  );

  if (error)
    return (
      <div className="flex flex-col">
        {bar}
        <p className="p-6 text-[13px] text-warn">Couldn't load: {error}</p>
      </div>
    );
  if (!sol || !hand)
    return (
      <div className="flex flex-col">
        {bar}
        <p className="p-6 text-[13px] text-ink-3">Loading a flop…</p>
      </div>
    );

  const node = hand.spot.node;
  const tokens = hand.spot.tokens;
  const names = [sol.sol.spot.oop, sol.sol.spot.ip];
  const c = streetContrib(sol, tokens);
  const pot = sol.sol.spot.pot + c[0] + c[1];
  const info = actionInfo(sol, tokens, node);
  const label = classOf(sol.sol.hands[node.player][hand.hand]);

  return (
    <div className="flex flex-col min-h-[calc(100vh-var(--header-h))]">
      {bar}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[minmax(320px,440px)_1fr] gap-px bg-line">
        <Panel
          title={`${names[node.player]} to act · ${node.player === 0 ? "OOP" : "IP"}`}
          right={`pot ${fmt(pot)} bb · ${fmt(sol.sol.spot.stack - c[node.player])} bb behind`}
        >
          <div className="p-4 flex flex-col gap-4">
            <div className="flex items-center gap-1.5">
              <Label className="mr-1">Flop</Label>
              {boardCards(sol.sol.flop).map((card) => (
                <CardChip key={card} card={card} size="sm" />
              ))}
            </div>
            <p className="text-[13px] text-ink-2">
              {describeFlopLine(sol, tokens)}
            </p>
            <div className="flex items-center gap-2">
              <CardChip card={hand.combo.slice(0, 2)} />
              <CardChip card={hand.combo.slice(2, 4)} />
              <span className="ml-2 font-mono text-[13px] text-ink-3">
                {label}
              </span>
            </div>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="sr-only">Your action</legend>
              {info.map((a, i) => (
                <button
                  key={a.token}
                  type="button"
                  disabled={!!answer}
                  onClick={() => choose(a.token)}
                  className={`relative h-10 px-3 flex items-center gap-2 rounded-chip border text-[13px] text-left overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    answer?.action === a.token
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
                        background: a.color,
                      }}
                    />
                  )}
                  <span className="relative font-mono text-[11px] text-ink-3">
                    {i + 1}
                  </span>
                  <Swatch color={a.color} />
                  <span className="relative text-ink">{a.label}</span>
                  {answer && (
                    <span className="relative ml-auto font-mono tabular-nums text-ink-2">
                      {(answer.g.mix[i] * 100).toFixed(0)}%
                    </span>
                  )}
                </button>
              ))}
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
                    · the solver plays {hand.combo} this way{" "}
                    {(answer.g.freq * 100).toFixed(0)}% of the time
                    {answer.g.verdict !== "best" &&
                      `; it prefers ${info.find((a) => a.token === answer.g.best)?.label}`}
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
                Keys 1–{node.actions.length} answer; Space deals the next hand.
              </p>
            )}
          </div>
        </Panel>
        <Panel
          title={answer ? `${names[node.player]} range at this spot` : "Range"}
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
    </div>
  );
}
