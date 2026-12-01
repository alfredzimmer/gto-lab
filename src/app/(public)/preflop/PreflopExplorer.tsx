"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import ActionButtons from "@/components/gto/ActionButtons";
import RangeGrid from "@/components/gto/RangeGrid";
import {
  type PreflopTree,
  actionColors,
  actionLabels,
  actionNames,
  contributions,
  describeLine,
  fmt,
  lineFrequency,
  reachAlong,
  toCallAt,
  loadPreflopTree,
  preflopGrid,
  stateAt,
} from "@/lib/gto/preflop";

type Status = "loading" | "ready" | "unavailable";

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
  const unreached = decision ? !decision.trained : false;
  const node = unreached ? null : decision;
  // One walk of the line per change, shared by the grid and the frequency.
  const reach = useMemo(
    () => (tree ? reachAlong(tree, tokens) : null),
    [tree, tokens],
  );
  const freq =
    tree && reach && tokens.length > 0
      ? lineFrequency(tree, tokens, reach)
      : null;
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
  const toCall = tree && node ? toCallAt(tree, tokens, node) : 0;

  const takeAction = useCallback(
    (a: string) => {
      if (node) setTokens((t) => [...t, `${node.position}:${a}`]);
    },
    [node],
  );

  // Undo steps back one action (a fold counts as an action).
  const undo = useCallback(() => setTokens((t) => t.slice(0, -1)), []);

  /** Jump to the first decision of `pos` with everyone before folding. */
  const foldTo = useCallback(
    (pos: string) => {
      if (!tree) return;
      const order = tree.data.positions;
      setTokens(order.slice(0, order.indexOf(pos)).map((p) => `${p}:f`));
    },
    [tree],
  );

  if (status === "loading") {
    return (
      <div className="flex min-h-[calc(100dvh-3rem)] sm:min-h-[calc(100vh-4rem)] items-center justify-center">
        <div className="text-slate-500">Loading preflop solution...</div>
      </div>
    );
  }
  if (status === "unavailable" || !tree || !state) {
    return (
      <div className="flex min-h-[calc(100dvh-3rem)] sm:min-h-[calc(100vh-4rem)] items-center justify-center px-4">
        <div className="max-w-lg text-center space-y-3">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Preflop solution not available
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Export it with{" "}
            <code className="font-mono">
              solver/scripts/export_preflop_web.py
            </code>
            .
          </p>
        </div>
      </div>
    );
  }

  const openers = tree.data.positions.slice(0, -1);

  return (
    <div className="min-h-[calc(100dvh-3rem)] sm:min-h-[calc(100vh-4rem)] bg-white dark:bg-[#0a0a0a]">
      <main className="container mx-auto px-3 sm:px-6 py-3 sm:py-8 max-w-[1500px]">
        <div className="sm:mb-6">
          <h1 className="sr-only sm:not-sr-only text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            6-max Preflop
          </h1>
          <p className="hidden sm:block text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Solved 6-max, 100bb preflop ranges for every position. Pick who
            opens, then walk the line; the grid shows the range of the player to
            act.
          </p>
        </div>

        {/* Quick start: who opens */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 mb-3 sm:mb-4 text-xs sm:text-sm">
          <span className="text-slate-500 dark:text-slate-400 mr-1">
            Folded to
          </span>
          {openers.map((p) => {
            const active =
              tokens.length === openers.indexOf(p) &&
              tokens.every((t) => t.endsWith(":f"));
            return (
              <button
                key={p}
                type="button"
                onClick={() => foldTo(p)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  active
                    ? "bg-blue-600 text-white"
                    : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                }`}
              >
                {p}
              </button>
            );
          })}
        </div>

        {/* Node header */}
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2 sm:p-4 mb-3 sm:mb-4 flex flex-wrap items-center gap-x-3 sm:gap-x-6 gap-y-1 sm:gap-y-2 text-xs sm:text-sm">
          <span className="text-slate-600 dark:text-slate-400">
            Pot <span className="font-mono">{fmt(pot)} BB</span>
          </span>
          <span className="text-slate-600 dark:text-slate-400">
            {describeLine(tokens)}
            {freq !== null && freq > 0 && (
              <span
                className="ml-2 text-slate-400"
                title="How often this exact line happens in the solved strategy, as a share of all deals"
              >
                ({freq < 0.001 ? "<0.1" : (freq * 100).toFixed(1)}% of deals)
              </span>
            )}
          </span>
          {node && (
            <span className="text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-900 dark:text-white">
                {node.position}
              </span>{" "}
              to act
              {toCall > 0 && node.actions.includes("c") && (
                <>
                  {" "}
                  · <span className="font-mono">{fmt(toCall)} BB</span> to call
                </>
              )}
              {grid && (
                <>
                  {" "}
                  · range{" "}
                  <span className="font-mono">{grid.rangePct.toFixed(1)}%</span>
                </>
              )}
            </span>
          )}
          <span className="ml-auto flex gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={undo}
              disabled={tokens.length === 0}
              className="px-3 py-1 rounded-md text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              Undo
            </button>
            <button
              type="button"
              onClick={() => setTokens([])}
              disabled={tokens.length === 0}
              className="px-3 py-1 rounded-md text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 disabled:opacity-40 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              Reset
            </button>
          </span>
        </div>

        <div className="mb-3 sm:mb-4">
          {node && grid ? (
            <ActionButtons
              actions={node.actions}
              labels={actionLabels(tree, tokens, node)}
              onAction={takeAction}
              layout="inline"
              suffix={(_a, i) => (
                <span className="font-mono text-[10px] sm:text-xs opacity-70">
                  {(grid.aggregate[i] * 100).toFixed(0)}%
                </span>
              )}
            />
          ) : (
            <div className="text-sm text-slate-600 dark:text-slate-400 py-2">
              {unreached &&
                "The solved strategy never takes this line, so there is no meaningful strategy here."}
              {state.kind === "flop" &&
                `Heads-up to the flop: ${state.spot.matchup}, pot ${fmt(state.spot.pot)} BB, ${fmt(state.spot.stack)} BB behind.${state.spot.rare ? " (The solved strategy almost never reaches this pot.)" : ""}`}
              {state.kind === "allin" && "All-in and called — showdown."}
              {state.kind === "won" &&
                `Everyone folds — ${state.winner} wins the pot.`}
              {state.kind === "unknown" &&
                "This line isn't in the exported solution."}{" "}
              Use Undo to step back.
            </div>
          )}
        </div>

        {node?.rare && (
          <div className="mb-3 text-xs text-amber-700 dark:text-amber-400">
            Rare line: some player takes it with under 0.01% of hands, so this
            strategy rests on very little data.
          </div>
        )}
        {node && grid && (
          <RangeGrid
            grid={grid}
            colors={actionColors(node)}
            names={actionNames(tokens, node)}
            emptyLabel="Not in range"
            emptyNote={`${node.position} never reaches this spot with this hand.`}
          />
        )}

        <p className="mt-6 text-[11px] sm:text-xs text-slate-400 dark:text-slate-500 max-w-3xl">
          Solved by CFR over the 169 starting-hand classes (
          {tree.data.iterations.toLocaleString()} iterations, NashConv{" "}
          {tree.data.nashConvBB.toFixed(5)} bb). The tree has open, 3-bet,
          squeeze, 4-bet and jam; no limps or overcalls. Postflop value is
          approximated by equity realization, so treat close mixes as close.
        </p>
      </main>
    </div>
  );
}
