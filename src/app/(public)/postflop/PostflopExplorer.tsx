"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import ActionStrip, {
  CardChip,
  type StripCard,
} from "@/components/study/ActionStrip";
import StudyGrid from "@/components/study/StudyGrid";
import {
  CenteredMessage,
  Notice,
  Stat,
  StudyShell,
} from "@/components/study/StudyShell";
import {
  type IndexedSolution,
  type PostflopIndexEntry,
  actionInfo,
  boardCards,
  fmt,
  loadIndex,
  loadSolution,
  postflopGrid,
  reachAlong,
  stateAt,
  streetContrib,
} from "@/lib/gto/postflop";

function takenText(t: string): string {
  if (t === "x") return "Check";
  if (t === "c") return "Call";
  if (t === "f") return "Fold";
  const amt = fmt(Number(t.slice(1)));
  return t[0] === "a"
    ? `All-in ${amt}`
    : t[0] === "r"
      ? `Raise ${amt}`
      : `Bet ${amt}`;
}

function takenColor(t: string): string {
  if (t === "x" || t === "c") return "var(--gto-call)";
  if (t === "f") return "var(--gto-fold)";
  if (t[0] === "a") return "var(--gto-allin)";
  return t[0] === "r" ? "var(--gto-raise-over)" : "var(--gto-raise-pot)";
}

export default function PostflopExplorer() {
  const params = useSearchParams();
  const [index, setIndex] = useState<PostflopIndexEntry[] | null>(null);
  const [spot, setSpot] = useState<string | null>(null);
  const [flop, setFlop] = useState<string | null>(null);
  const [sol, setSol] = useState<IndexedSolution | null>(null);
  const [tokens, setTokens] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadIndex().then((entries) => {
      setIndex(entries);
      const wanted = params.get("spot");
      const first = entries.find((e) => e.spot === wanted) ?? entries[0];
      if (first) {
        setSpot(first.spot);
        setFlop(first.flop);
      }
    });
  }, [params]);

  useEffect(() => {
    if (!spot || !flop) return;
    setSol(null);
    setTokens([]);
    setError(null);
    loadSolution(spot, flop)
      .then(setSol)
      .catch((e) => setError(String(e)));
  }, [spot, flop]);

  const spots = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of index ?? []) m.set(e.spot, e.matchup);
    return [...m.entries()];
  }, [index]);
  const flops = useMemo(
    () => (index ?? []).filter((e) => e.spot === spot),
    [index, spot],
  );

  const state = useMemo(
    () => (sol ? stateAt(sol, tokens) : null),
    [sol, tokens],
  );
  const node = state?.kind === "decision" ? state.node : null;
  const reach = useMemo(
    () => (sol ? reachAlong(sol, tokens) : null),
    [sol, tokens],
  );
  const grid = useMemo(
    () => (sol && node && reach ? postflopGrid(sol, node, reach) : null),
    [sol, node, reach],
  );
  const info = useMemo(
    () => (sol && node ? actionInfo(sol, tokens, node) : []),
    [sol, tokens, node],
  );
  const pick = useCallback((t: string) => setTokens((x) => [...x, t]), []);

  const wantedSpot = params.get("spot");
  const wantedMissing =
    index !== null && !!wantedSpot && !index.some((e) => e.spot === wantedSpot);

  if (index === null)
    return <CenteredMessage>Loading flop library…</CenteredMessage>;
  if (index.length === 0)
    return (
      <CenteredMessage>
        The flop library is still being built — no flops are solved yet. Run{" "}
        <code className="font-mono">
          solver/scripts/build_postflop_library.py
        </code>
        .
      </CenteredMessage>
    );

  const pos = sol ? [sol.sol.spot.oop, sol.sol.spot.ip] : ["OOP", "IP"];
  const contrib = sol ? streetContrib(sol, tokens) : [0, 0];
  const pot = sol ? sol.sol.spot.pot + contrib[0] + contrib[1] : 0;
  const cards: StripCard[] = [];
  if (sol) {
    cards.push({ title: "Flop", board: boardCards(sol.sol.flop) });
    tokens.forEach((t, i) => {
      const n = sol.nodes.get(tokens.slice(0, i).join(" "));
      cards.push({
        title: n ? pos[n.player] : "?",
        taken: takenText(t),
        takenColor: takenColor(t),
      });
    });
  }

  return (
    <StudyShell
      canBack={tokens.length > 0}
      onBack={() => setTokens((t) => t.slice(0, -1))}
      onReset={() => setTokens([])}
      spotBar={
        <>
          <label className="flex items-center gap-1.5">
            <span className="text-ink-3">Spot</span>
            <select
              value={spot ?? ""}
              onChange={(e) => {
                setSpot(e.target.value);
                setFlop(
                  index.find((x) => x.spot === e.target.value)?.flop ?? null,
                );
              }}
              className="rounded-chip bg-surface-1 border border-line px-2 py-1 text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {spots.map(([id, matchup]) => (
                <option key={id} value={id}>
                  {matchup}
                </option>
              ))}
            </select>
          </label>
          {sol && <Stat label="Pot">{fmt(pot)}</Stat>}
          {sol && (
            <Stat label="Stack">
              {fmt(sol.sol.spot.stack - Math.max(...contrib))}
            </Stat>
          )}
          {sol && (
            <Stat
              label="Accuracy"
              title="Exact exploitability of this solution: what a perfect opponent could win against it, as a share of the pot. Lower is better."
            >
              {sol.sol.exploitability_pct_pot.toFixed(2)}% pot
            </Stat>
          )}
        </>
      }
      footnote={
        <>
          Ranges come from the 6-max preflop solution. Each flop is solved by
          tabular CFR; accuracy is its exact exploitability. Bet tree: flop 33%
          / 75%, turn 66%, river 75%, one raise per street (3× or all-in). Hover
          a hand to see every combo — suits matter postflop.
        </>
      }
    >
      {wantedMissing && (
        <Notice tone="warn">
          That spot has no solved flops yet. Showing the spots that do.
        </Notice>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-3">Solved flops</span>
        {flops.map((f) => (
          <button
            key={f.flop}
            type="button"
            onClick={() => setFlop(f.flop)}
            aria-pressed={f.flop === flop}
            aria-label={`Flop ${f.flop}, accuracy ${f.pct_pot.toFixed(2)}% pot`}
            className={`flex gap-0.5 rounded-card p-1 border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              f.flop === flop
                ? "border-accent bg-surface-2"
                : "border-line bg-surface-1 hover:border-line-strong"
            }`}
          >
            {boardCards(f.flop).map((c) => (
              <CardChip key={c} card={c} size="sm" />
            ))}
          </button>
        ))}
      </div>

      {error && (
        <Notice tone="warn">Couldn&apos;t load this flop: {error}</Notice>
      )}
      {!sol && !error && (
        <div className="text-sm text-ink-3">Loading flop…</div>
      )}

      {sol && (
        <ActionStrip
          cards={cards}
          current={
            node
              ? {
                  title: pos[node.player],
                  sub: `${fmt(sol.sol.spot.stack - contrib[node.player])} BB`,
                }
              : undefined
          }
          options={
            node && grid
              ? info.map((a, i) => ({
                  token: a.token,
                  label: a.label,
                  freq: grid.aggregate[i],
                  color: a.color,
                }))
              : []
          }
          onPick={pick}
          onRewind={(i) => setTokens((t) => t.slice(0, Math.max(i - 1, 0)))}
        />
      )}

      {state?.kind === "fold" && (
        <Notice>{pos[state.winner]} wins the pot.</Notice>
      )}
      {state?.kind === "street-over" && (
        <Notice>
          {state.allIn
            ? "All-in and called on the flop."
            : "Flop action is closed."}{" "}
          Turn and river solutions aren&apos;t in the library yet.
        </Notice>
      )}

      {sol && node && grid && (
        <StudyGrid
          cells={grid.cells}
          actions={info.map((a) => ({
            token: a.token,
            name: a.name,
            color: a.color,
          }))}
          aggregate={grid.aggregate}
          totalCombos={grid.totalCombos}
          rangeTitle={`${pos[node.player]} · ${grid.totalCombos.toFixed(0)} combos`}
          reserve={400}
        />
      )}
    </StudyShell>
  );
}
