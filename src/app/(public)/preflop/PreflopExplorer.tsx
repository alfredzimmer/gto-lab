"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import ActionStrip, { type StripCard } from "@/components/study/ActionStrip";
import StudyGrid, {
  type StudyAction,
  type StudyCell,
} from "@/components/study/StudyGrid";
import {
  CenteredMessage,
  Notice,
  Stat,
  StudyShell,
} from "@/components/study/StudyShell";
import {
  type PreflopTree,
  actionColors,
  actionLabels,
  actionNames,
  contributions,
  describeLine,
  fmt,
  lineFrequency,
  loadPreflopTree,
  preflopGrid,
  reachAlong,
  stateAt,
  toCallAt,
} from "@/lib/gto/preflop";

type Status = "loading" | "ready" | "unavailable";

/** Short text for a taken action on a strip card. */
function takenText(act: string): string {
  if (act === "f") return "Fold";
  if (act === "c") return "Call";
  if (act[0] === "a") return `All-in ${fmt(Number(act.slice(1)))}`;
  return `Raise ${fmt(Number(act.slice(1)))}`;
}

function takenColor(act: string): string {
  if (act === "f") return "var(--gto-fold)";
  if (act === "c") return "var(--gto-call)";
  if (act[0] === "a") return "var(--gto-allin)";
  return "var(--gto-raise-pot)";
}

export default function PreflopExplorer() {
  const [tree, setTree] = useState<PreflopTree | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [tokens, setTokens] = useState<string[]>([]);

  useEffect(() => {
    loadPreflopTree()
      .then((t) => {
        setTree(t);
        setStatus("ready");
      })
      .catch(() => setStatus("unavailable"));
  }, []);

  const state = useMemo(
    () => (tree ? stateAt(tree, tokens) : null),
    [tree, tokens],
  );
  const decision = state?.kind === "decision" ? state.node : null;
  // An untrained node holds the uniform placeholder, not solved play.
  const untrained = decision ? !decision.trained : false;
  const node = untrained ? null : decision;
  // One walk of the line per change, shared by the grid and the frequency.
  const reach = useMemo(
    () => (tree ? reachAlong(tree, tokens) : null),
    [tree, tokens],
  );
  const grid = useMemo(
    () =>
      tree && node && reach ? preflopGrid(tree, tokens, node, reach) : null,
    [tree, tokens, node, reach],
  );
  const contrib = useMemo(
    () => (tree ? contributions(tree, tokens) : {}),
    [tree, tokens],
  );
  const pot = Object.values(contrib).reduce((s, v) => s + v, 0);
  const freq =
    tree && reach && tokens.length > 0
      ? lineFrequency(tree, tokens, reach)
      : null;

  const pick = useCallback(
    (a: string) => {
      if (decision) setTokens((t) => [...t, `${decision.position}:${a}`]);
    },
    [decision],
  );

  const foldTo = useCallback(
    (pos: string) => {
      if (!tree) return;
      const order = tree.data.positions;
      setTokens(order.slice(0, order.indexOf(pos)).map((p) => `${p}:f`));
    },
    [tree],
  );

  if (status === "loading")
    return <CenteredMessage>Loading preflop solution…</CenteredMessage>;
  if (status === "unavailable" || !tree || !state) {
    return (
      <CenteredMessage>
        Preflop solution not available. Export it with{" "}
        <code className="font-mono">solver/scripts/export_preflop_web.py</code>.
      </CenteredMessage>
    );
  }

  const cards: StripCard[] = tokens.map((t) => {
    const [pos, act] = t.split(":");
    return { title: pos, taken: takenText(act), takenColor: takenColor(act) };
  });
  const colors = node ? actionColors(node) : {};
  const names = node ? actionNames(tokens, node) : {};
  const labels = node ? actionLabels(tree, tokens, node) : {};
  const actions: StudyAction[] = node
    ? node.actions.map((a) => ({ token: a, name: names[a], color: colors[a] }))
    : [];
  const cells: StudyCell[] =
    grid && reach && node
      ? grid.cells.map((c, i) => ({
          label: c.label,
          weight: reach[node.position][i],
          probs: c.probs,
          combos: [],
        }))
      : [];
  const toCall = node ? toCallAt(tree, tokens, node) : 0;
  const openers = tree.data.positions.slice(0, -1);
  const firstIn =
    tokens.length > 0 && tokens.every((t) => t.endsWith(":f"))
      ? tokens.length
      : tokens.length === 0
        ? 0
        : -1;

  return (
    <StudyShell
      canBack={tokens.length > 0}
      onBack={() => setTokens((t) => t.slice(0, -1))}
      onReset={() => setTokens([])}
      spotBar={
        <>
          <span className="font-semibold text-ink">6-max Cash · 100bb</span>
          <span className="flex flex-wrap items-center gap-1">
            {openers.map((p, i) => (
              <button
                key={p}
                type="button"
                onClick={() => foldTo(p)}
                aria-pressed={firstIn === i}
                className={`px-2 py-1 rounded-chip font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  firstIn === i
                    ? "bg-accent/15 text-accent"
                    : "bg-surface-1 text-ink-2 hover:text-ink hover:bg-surface-2"
                }`}
              >
                {p} RFI
              </button>
            ))}
          </span>
          <Stat label="Pot">{fmt(pot)}</Stat>
          {node && toCall > 0 && node.actions.includes("c") && (
            <Stat label="To call">{fmt(toCall)}</Stat>
          )}
          {freq !== null && freq > 0 && (
            <Stat
              label="Line freq"
              title="How often this exact line happens, as a share of all deals"
            >
              {freq < 0.001 ? "<0.1" : (freq * 100).toFixed(1)}%
            </Stat>
          )}
        </>
      }
      footnote={
        <>
          Solved by CFR over the 169 starting-hand classes (
          {tree.data.iterations.toLocaleString()} iterations, NashConv{" "}
          {tree.data.nashConvBB.toFixed(5)} bb). Tree: open, 3-bet, squeeze,
          4-bet, jam; no limps or overcalls. Postflop value is approximated by
          equity realization, so treat close mixes as close. Cell fill height =
          share of the hand still in the range.
        </>
      }
    >
      <ActionStrip
        cards={cards}
        current={
          decision
            ? {
                title: decision.position,
                sub: `${fmt(tree.data.stack - (contrib[decision.position] ?? 0))} BB`,
              }
            : undefined
        }
        options={
          node && grid
            ? node.actions.map((a, i) => ({
                token: a,
                label: labels[a].replace(/\s*\(.*\)$/, ""),
                freq: grid.aggregate[i],
                color: colors[a],
              }))
            : []
        }
        onPick={pick}
        onRewind={(i) => setTokens((t) => t.slice(0, i))}
      />
      <div className="text-xs text-ink-3 min-h-[1rem]">
        {describeLine(tokens)}
      </div>

      {untrained && (
        <Notice>
          The solved strategy never takes this line, so there is no meaningful
          strategy here. Go back a step.
        </Notice>
      )}
      {node?.rare && (
        <Notice tone="warn">
          Rare line: some player takes it with under 0.01% of hands, so this
          strategy rests on very little data.
        </Notice>
      )}
      {state.kind === "flop" && (
        <Notice>
          Heads-up to the flop: {state.spot.matchup}, pot {fmt(state.spot.pot)}{" "}
          BB, {fmt(state.spot.stack)} BB behind.
          {state.spot.rare ? (
            " The solved strategy almost never reaches this pot."
          ) : (
            <>
              {" "}
              <Link
                href={`/postflop?spot=${encodeURIComponent(state.spot.id)}`}
                className="text-accent underline underline-offset-2 hover:text-ink"
              >
                Study the flop →
              </Link>
            </>
          )}
        </Notice>
      )}
      {state.kind === "allin" && <Notice>All-in and called — showdown.</Notice>}
      {state.kind === "won" && (
        <Notice>Everyone folds — {state.winner} wins the pot.</Notice>
      )}
      {state.kind === "unknown" && (
        <Notice>This line isn&apos;t in the exported solution.</Notice>
      )}

      {node && grid && (
        <StudyGrid
          cells={cells}
          actions={actions}
          aggregate={grid.aggregate}
          totalCombos={(grid.rangePct / 100) * 1326}
          rangeTitle={`${node.position} · ${grid.rangePct.toFixed(1)}% of hands`}
        />
      )}
    </StudyShell>
  );
}
