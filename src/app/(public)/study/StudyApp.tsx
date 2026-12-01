"use client";

/**
 * One continuous study line, preflop through the river (docs/design/08):
 * walk preflop; when the hand reaches a solved flop pot, deal a flop from the
 * library and keep going; when a street's action closes, deal the next card
 * and it is re-solved in the browser (WASM). Rewind from any card.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActionHands,
  ActionLine,
  EquityChart,
  type EquitySeries,
  CardChip,
  CardPicker,
  type GridAction,
  type GridCell,
  HandDetail,
  Label,
  type LineItem,
  Panel,
  RangeGrid,
  SolveProgressBar,
  Stat,
  StrategyBook,
  ToAct,
  useFocusCell,
} from "@/components/study/terminal";
import { fmt } from "@/lib/gto/format";
import {
  type IndexedSolution,
  type PostflopIndexEntry,
  actionInfo,
  boardCards,
  describeBetTree,
  displayCombo,
  loadIndex,
  loadSolution,
  postflopGrid,
  reachAlong as postReach,
  stateAt as postState,
  streetContrib,
} from "@/lib/gto/postflop";
import {
  type PreflopTree,
  actionColors,
  actionLabels,
  actionNames,
  contributions,
  lineFrequency,
  loadPreflopTree,
  preflopGrid,
  reachAlong as preReach,
  stateAt as preState,
  toCallAt,
} from "@/lib/gto/preflop";
import { COMBOS_PER_KIND, handClasses } from "@/lib/gto/ranges";
import {
  type FlopTable,
  canonicalize,
  loadFlopTable,
  nearestSolved,
  relabelSolution,
  suitMapBetween,
} from "@/lib/gto/flops";
import { type EquityCurve, equityCurve } from "@/lib/gto/equity-chart";
import {
  type EquityOutput,
  SolveCancelled,
  rangeEquityInBrowser,
  solveInBrowser,
} from "@/lib/gto/solver-client";
import {
  COMBO_STRINGS,
  type SolveSpec,
  cardInt,
  comboIndex,
  nextStreetSpec,
  toSolution,
} from "@/lib/gto/streets";

const CLASSES = handClasses();
const STREET_NAME: Record<number, string> = {
  3: "Flop",
  4: "Turn",
  5: "River",
};
/** Re-solves stop at this exploitability (% of pot) or 400 iterations. */
const RESOLVE_TARGET = 0.5;
/** Equity chart series colours: validated with the dataviz palette checker
 * (dark surface #0f1a1f: lightness band, CVD ΔE 13.1, contrast >= 3:1). */
const EQ_COLORS = ["#cf7a33", "#2fa999"] as const; // OOP, IP
/** Single "in range" action for range-only grids. Muted mint: presence, not an action. */
const PRESENCE: GridAction = {
  token: "in",
  name: "In range",
  color: "color-mix(in srgb, var(--color-accent) 45%, var(--color-surface-2))",
};

interface Street {
  sol: IndexedSolution;
  tokens: string[];
}

interface Solving {
  street: string;
  card: string;
  iteration: number;
  pctPot: number | null;
  error?: string;
}

function preTaken(act: string): { text: string; color: string } {
  if (act === "f") return { text: "Fold", color: "var(--gto-fold)" };
  if (act === "c") return { text: "Call", color: "var(--gto-call)" };
  if (act[0] === "a")
    return {
      text: `All-in ${fmt(Number(act.slice(1)))}`,
      color: "var(--gto-allin)",
    };
  return {
    text: `Raise ${fmt(Number(act.slice(1)))}`,
    color: "var(--gto-raise-pot)",
  };
}

export default function StudyApp() {
  const [tree, setTree] = useState<PreflopTree | null>(null);
  const [index, setIndex] = useState<PostflopIndexEntry[]>([]);
  const [failed, setFailed] = useState(false);
  const [indexFailed, setIndexFailed] = useState(false);
  const [pre, setPre] = useState<string[]>([]);
  // `flop` is the library file to load; `flopWanted` the user's own board
  // when it's a suit relabelling of that file; `flopApprox` the user's board
  // when only the nearest solved texture could be shown.
  const [flop, setFlop] = useState<string | null>(null);
  const [flopWanted, setFlopWanted] = useState<string[] | null>(null);
  const [flopApprox, setFlopApprox] = useState<string | null>(null);
  const [flopPicks, setFlopPicks] = useState<string[]>([]);
  const [flopTable, setFlopTable] = useState<FlopTable | null>(null);
  const [flopError, setFlopError] = useState<string | null>(null);
  const [streets, setStreets] = useState<Street[]>([]);
  const [solving, setSolving] = useState<Solving | null>(null);
  const cancelSolve = useRef<(() => void) | null>(null);
  const [rangeSide, setRangeSide] = useState<0 | 1>(0);

  useEffect(() => {
    loadPreflopTree()
      .then(setTree)
      .catch(() => setFailed(true));
    loadIndex()
      .then(setIndex)
      .catch(() => setIndexFailed(true));
  }, []);

  const pState = useMemo(
    () => (tree ? preState(tree, pre) : null),
    [tree, pre],
  );
  const spot = pState?.kind === "flop" ? pState.spot : null;
  const spotFlops = useMemo(
    () => (spot ? index.filter((e) => e.spot === spot.id) : []),
    [index, spot],
  );

  // Load the chosen library flop; ignore responses for a flop the user left.
  useEffect(() => {
    setStreets([]);
    setFlopError(null);
    if (!spot || !flop) return;
    let stale = false;
    loadSolution(spot.id, flop)
      .then((s) => {
        if (stale) return;
        const shown = flopWanted
          ? relabelSolution(s, suitMapBetween(boardCards(flop), flopWanted))
          : s;
        setStreets([{ sol: shown, tokens: [] }]);
      })
      .catch((e) => !stale && setFlopError(String(e)));
    return () => {
      stale = true;
    };
  }, [spot, flop, flopWanted]);

  /** Pick a flop: a solved file directly, or any 3 cards. */
  const chooseFlop = useCallback(
    (
      file: string | null,
      wanted: string[] | null = null,
      approx: string | null = null,
    ) => {
      setFlop(file);
      setFlopWanted(wanted);
      setFlopApprox(approx);
      setFlopPicks([]);
    },
    [],
  );
  const dealAnyFlop = useCallback(
    async (cards: string[]) => {
      if (!spot) return;
      const byCanon = new Map(
        spotFlops.map((e) => [canonicalize(boardCards(e.flop)).canon, e.flop]),
      );
      const { canon } = canonicalize(cards);
      const exact = byCanon.get(canon);
      if (exact) return chooseFlop(exact, cards);
      // The texture table is only needed for non-exact flops: load on first use.
      let table = flopTable;
      if (!table) {
        try {
          table = await loadFlopTable();
          setFlopTable(table);
        } catch {
          setFlopPicks([]);
          return setFlopError(
            `${cards.join(" ")} isn't solved and the texture table couldn't load, so there's no nearest board to show.`,
          );
        }
      }
      const near = nearestSolved(table, canon, [...byCanon.keys()]);
      if (near)
        return chooseFlop(byCanon.get(near) ?? null, null, cards.join(""));
      setFlopPicks([]);
      setFlopError(
        `${cards.join(" ")} isn't solved and no solved flop is close enough to show.`,
      );
    },
    [spot, spotFlops, flopTable, chooseFlop],
  );

  const stopSolve = useCallback(() => {
    cancelSolve.current?.();
    cancelSolve.current = null;
    setSolving(null);
  }, []);
  useEffect(() => () => cancelSolve.current?.(), []);

  const phase: "pre" | "pick" | "post" = !spot
    ? "pre"
    : streets.length
      ? "post"
      : "pick";
  const cur = streets[streets.length - 1];

  /* ---- preflop derived ---- */
  const pReach = useMemo(
    () => (tree ? preReach(tree, pre) : null),
    [tree, pre],
  );
  const pDecision = pState?.kind === "decision" ? pState.node : null;
  const pNode = pDecision?.trained ? pDecision : null;
  const pGrid = useMemo(
    () =>
      tree && pNode && pReach ? preflopGrid(tree, pre, pNode, pReach) : null,
    [tree, pre, pNode, pReach],
  );
  const contrib = useMemo(
    () => (tree ? contributions(tree, pre) : {}),
    [tree, pre],
  );

  /* ---- postflop derived (current street) ---- */
  const sState = useMemo(
    () => (cur ? postState(cur.sol, cur.tokens) : null),
    [cur],
  );
  const sNode =
    phase === "post" && !solving && sState?.kind === "decision"
      ? sState.node
      : null;
  const sReach = useMemo(
    () => (cur ? postReach(cur.sol, cur.tokens) : null),
    [cur],
  );
  const sGrid = useMemo(
    () =>
      cur && sNode && sReach
        ? postflopGrid(
            cur.sol,
            sNode,
            sReach,
            // Show EVs as the actor's expected pot share (see postflopGrid).
            cur.sol.sol.spot.pot / 2 +
              streetContrib(cur.sol, cur.tokens)[sNode.player],
          )
        : null,
    [cur, sNode, sReach],
  );
  const sInfo = useMemo(
    () => (cur && sNode ? actionInfo(cur.sol, cur.tokens, sNode) : []),
    [cur, sNode],
  );
  const boardLen = cur ? cur.sol.sol.flop.length / 2 : 0;

  // Range-vs-range equity at the current postflop line (computed in WASM).
  const equityKey =
    phase === "post" && cur && !solving
      ? `${cur.sol.sol.flop}|${streets.length}|${cur.tokens.join(" ")}`
      : null;
  const [equity, setEquity] = useState<{
    key: string;
    curves?: [EquityCurve, EquityCurve];
    error?: string;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: cur and sReach are captured with equityKey, which encodes the line
  useEffect(() => {
    if (!equityKey) return;
    if (!cur || !sReach) {
      setEquity({
        key: equityKey,
        error: "no ranges at this point of the line",
      });
      return;
    }
    const weights = ([0, 1] as const).map((p) => {
      const w = new Array(1326).fill(0);
      cur.sol.sol.hands[p].forEach((h, i) => {
        w[comboIndex(cardInt(h.slice(0, 2)), cardInt(h.slice(2, 4)))] =
          sReach[p][i];
      });
      return w;
    });
    let stale = false;
    setEquity({ key: equityKey });
    rangeEquityInBrowser({
      board: cur.sol.sol.flop,
      oop: weights[0],
      ip: weights[1],
    })
      .then((out: EquityOutput) => {
        if (stale) return;
        const curves = [0, 1].map((p) =>
          equityCurve(out.hands[p], out.equity[p], weights[p], (c) =>
            displayCombo(COMBO_STRINGS[c]),
          ),
        ) as [EquityCurve, EquityCurve];
        setEquity({ key: equityKey, curves });
      })
      .catch((e) => {
        if (stale || e instanceof SolveCancelled) return;
        setEquity({ key: equityKey, error: (e as Error).message });
      });
    return () => {
      stale = true;
    };
  }, [equityKey]);
  const canDeal =
    phase === "post" &&
    sState?.kind === "street-over" &&
    !sState.allIn &&
    boardLen < 5;

  /* ---- navigation ---- */
  const rewindPre = useCallback(
    (n: number) => {
      stopSolve();
      setPre((p) => p.slice(0, n));
      chooseFlop(null);
      setStreets([]);
    },
    [stopSolve, chooseFlop],
  );
  /** Keep streets[0..i] and cut street i's line to its first n actions. */
  const rewindStreet = useCallback(
    (i: number, n: number) => {
      stopSolve();
      setStreets((ss) =>
        ss
          .slice(0, i + 1)
          .map((s, k) =>
            k === i ? { ...s, tokens: s.tokens.slice(0, n) } : s,
          ),
      );
    },
    [stopSolve],
  );
  const back = useCallback(() => {
    if (solving) return stopSolve();
    if (cur?.tokens.length)
      return rewindStreet(streets.length - 1, cur.tokens.length - 1);
    if (streets.length > 1) return setStreets((ss) => ss.slice(0, -1));
    if (flop) return chooseFlop(null);
    setPre((p) => p.slice(0, -1));
  }, [solving, stopSolve, cur, streets.length, rewindStreet, flop, chooseFlop]);
  const reset = useCallback(() => rewindPre(0), [rewindPre]);
  const startAt = useCallback(
    (pos: string) => {
      if (!tree) return;
      stopSolve();
      const order = tree.data.positions;
      setPre(order.slice(0, order.indexOf(pos)).map((p) => `${p}:f`));
      chooseFlop(null);
      setStreets([]);
    },
    [tree, stopSolve, chooseFlop],
  );

  /** Deal `card` after the current street closed and re-solve in the browser. */
  const deal = useCallback(
    (card: string) => {
      if (!cur) return;
      stopSolve();
      const street = STREET_NAME[boardLen + 1];
      let spec: SolveSpec;
      try {
        spec = nextStreetSpec(cur.sol, cur.tokens, card, {
          target_pct_pot: RESOLVE_TARGET,
        });
      } catch (e) {
        return setSolving({
          street,
          card,
          iteration: 0,
          pctPot: null,
          error: (e as Error).message,
        });
      }
      setSolving({ street, card, iteration: 0, pctPot: null });
      const job = solveInBrowser(spec, (p) =>
        setSolving((s) =>
          s ? { ...s, iteration: p.iteration, pctPot: p.pct_pot } : s,
        ),
      );
      cancelSolve.current = job.cancel;
      job.result
        .then((out) => {
          cancelSolve.current = null;
          setSolving(null);
          setStreets((ss) => [
            ...ss,
            { sol: toSolution(cur.sol, spec, out), tokens: [] },
          ]);
        })
        .catch((e) => {
          if (e instanceof SolveCancelled) return; // user moved on
          setSolving((s) => (s ? { ...s, error: (e as Error).message } : s));
        });
    },
    [cur, boardLen, stopSolve],
  );

  if (failed)
    return (
      <Centered>
        Couldn&apos;t load the preflop solution. Reload to try again.
      </Centered>
    );
  if (!tree || !pState) return <Centered>Loading solutions…</Centered>;

  /* ---- action line ---- */
  const items: LineItem[] = pre.map((t, i) => {
    const [who, act] = t.split(":");
    const tk = preTaken(act);
    return {
      kind: "action",
      who,
      text: tk.text,
      color: tk.color,
      onRewind: () => rewindPre(i),
    };
  });
  const posNames = spot ? [spot.oop, spot.ip] : ["", ""];
  streets.forEach((st, si) => {
    const cards = boardCards(st.sol.sol.flop);
    const prevLen = si === 0 ? 0 : streets[si - 1].sol.sol.flop.length / 2;
    items.push({
      kind: "board",
      street: STREET_NAME[cards.length],
      cards: cards.slice(prevLen),
      onRewind: () => {
        stopSolve();
        if (si === 0) chooseFlop(null);
        else setStreets((ss) => ss.slice(0, si));
      },
    });
    st.tokens.forEach((t, i) => {
      const prefix = st.tokens.slice(0, i);
      const n = st.sol.nodes.get(prefix.join(" "));
      const a = n
        ? actionInfo(st.sol, prefix, n).find((x) => x.token === t)
        : undefined;
      items.push({
        kind: "action",
        who: n ? posNames[n.player] : "?",
        text: a ? a.label.replace(/\s*\(.*\)$/, "") : t,
        color: a?.color,
        onRewind: () => rewindStreet(si, i),
      });
    });
  });

  let current: React.ReactNode = null;
  if (phase === "pre" && pNode && pGrid) {
    const labels = actionLabels(tree, pre, pNode);
    const colors = actionColors(pNode);
    current = (
      <ToAct
        who={pNode.position}
        sub={`${fmt(tree.data.stack - (contrib[pNode.position] ?? 0))} bb`}
        options={pNode.actions.map((a, i) => ({
          token: a,
          label: labels[a].replace(/\s*\(.*\)$/, ""),
          freq: pGrid.aggregate[i],
          color: colors[a],
        }))}
        onPick={(a) => setPre((p) => [...p, `${pNode.position}:${a}`])}
      />
    );
  } else if (phase === "pick" && spot) {
    current = (
      <div className="px-3 py-2 min-w-[220px]">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
          Deal the flop
        </span>
        {spotFlops.length === 0 ? (
          <p className="mt-1 text-[12px] text-ink-2 max-w-[240px]">
            {indexFailed
              ? "Couldn't load the flop library. Reload to try again."
              : spot.rare
                ? "This pot almost never happens."
                : "No solved flops for this pot yet."}
          </p>
        ) : (
          <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[460px]">
            {spotFlops.map((f) => (
              <button
                key={f.flop}
                type="button"
                onClick={() => chooseFlop(f.flop)}
                aria-pressed={f.flop === flop && !flopWanted && !flopApprox}
                aria-label={`Flop ${f.flop}, exploitability ${f.pct_pot.toFixed(2)}% of pot`}
                className={`flex gap-0.5 rounded-chip p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  f.flop === flop && !flopWanted && !flopApprox
                    ? "ring-1 ring-accent"
                    : "hover:bg-surface-1"
                }`}
              >
                {boardCards(f.flop).map((c) => (
                  <CardChip key={c} card={c} size="sm" />
                ))}
              </button>
            ))}
          </div>
        )}
        {spotFlops.length > 0 && (
          <div className="mt-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-3">
              Or any flop {flopPicks.length > 0 && `· ${flopPicks.join(" ")}`}
            </span>
            <div className="mt-1 w-[440px]">
              <CardPicker
                dead={new Set()}
                selected={new Set(flopPicks)}
                onPick={(c) => {
                  const next = flopPicks.includes(c)
                    ? flopPicks.filter((x) => x !== c)
                    : [...flopPicks, c];
                  if (next.length === 3) dealAnyFlop(next);
                  else setFlopPicks(next);
                }}
              />
            </div>
          </div>
        )}
        {flop && !flopError && (
          <p className="mt-1 text-[11px] text-ink-3">Loading flop…</p>
        )}
        {flopError && (
          <p className="mt-1 text-[11px] text-warn max-w-[440px]">
            {flopError}
          </p>
        )}
      </div>
    );
  } else if (solving) {
    current = (
      <div className="px-3 py-2">
        {solving.error && cur ? (
          <>
            <p className="text-[12px] text-warn max-w-[440px]">
              Couldn&apos;t solve the {solving.street.toLowerCase()} (
              {solving.card}): {solving.error}
            </p>
            <div className="mt-1.5 w-[440px]">
              <CardPicker
                dead={
                  new Set([
                    ...boardCards(cur.sol.sol.flop),
                    ...(flopApprox ? boardCards(flopApprox) : []),
                  ])
                }
                onPick={deal}
              />
            </div>
          </>
        ) : (
          <SolveProgressBar
            street={`${solving.street} ${solving.card}`}
            iteration={solving.iteration}
            pctPot={solving.pctPot}
            target={RESOLVE_TARGET}
          />
        )}
      </div>
    );
  } else if (canDeal && cur) {
    current = (
      <div className="px-3 py-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-accent">
          Deal the {STREET_NAME[boardLen + 1].toLowerCase()}
        </span>
        <div className="mt-1.5 w-[440px]">
          <CardPicker
            dead={
              new Set([
                ...boardCards(cur.sol.sol.flop),
                ...(flopApprox ? boardCards(flopApprox) : []),
              ])
            }
            onPick={deal}
          />
        </div>
      </div>
    );
  } else if (phase === "post" && sNode && sGrid && cur) {
    const c = streetContrib(cur.sol, cur.tokens);
    current = (
      <ToAct
        who={posNames[sNode.player]}
        sub={`${fmt(cur.sol.sol.spot.stack - c[sNode.player])} bb`}
        options={sInfo.map((a, i) => ({
          token: a.token,
          label: a.label,
          freq: sGrid.aggregate[i],
          color: a.color,
        }))}
        onPick={(t) =>
          setStreets((ss) =>
            ss.map((s, k) =>
              k === ss.length - 1 ? { ...s, tokens: [...s.tokens, t] } : s,
            ),
          )
        }
      />
    );
  }

  /* ---- grid content for the current view ---- */
  let gridActions: GridAction[] = [];
  let cells: GridCell[] = [];
  let aggregate: number[] = [];
  let totalCombos = 0;
  let gridTitle = "";
  if (phase === "pre" && pNode && pGrid && pReach) {
    const names = actionNames(pre, pNode);
    const colors = actionColors(pNode);
    gridActions = pNode.actions.map((a) => ({
      token: a,
      name: names[a],
      color: colors[a],
    }));
    cells = pGrid.cells.map((c, i) => ({
      label: c.label,
      weight: pReach[pNode.position][i],
      probs: c.probs,
      combos: [],
    }));
    aggregate = pGrid.aggregate;
    totalCombos = (pGrid.rangePct / 100) * 1326;
    gridTitle = `${pNode.position} range · ${pGrid.rangePct.toFixed(1)}%`;
  } else if (phase === "post" && sNode && sGrid) {
    gridActions = sInfo.map((a) => ({
      token: a.token,
      name: a.name,
      color: a.color,
    }));
    cells = sGrid.cells;
    aggregate = sGrid.aggregate;
    totalCombos = sGrid.totalCombos;
    gridTitle = `${posNames[sNode.player]} range · ${sGrid.totalCombos.toFixed(0)} combos`;
  } else if ((canDeal || solving) && cur && sReach) {
    // Dealing the next street: show each player's range at the closed line.
    const p = rangeSide;
    const presence = {
      path: "",
      player: p,
      actions: ["in"],
      strategy: [new Array(cur.sol.sol.hands[p].length).fill(1)],
    };
    const g = postflopGrid(cur.sol, presence, sReach);
    gridActions = [PRESENCE];
    cells = g.cells;
    aggregate = [1];
    totalCombos = g.totalCombos;
    gridTitle = `${posNames[p]} range to the ${STREET_NAME[boardLen + 1].toLowerCase()} · ${g.totalCombos.toFixed(0)} combos`;
  } else if (phase === "pick" && spot && pReach) {
    // Show each player's range going to the flop.
    const who = posNames[rangeSide];
    const r = pReach[who];
    gridActions = [PRESENCE];
    let w = 0;
    cells = CLASSES.map((cls, i) => {
      w += r[i] * COMBOS_PER_KIND[cls.kind];
      return {
        label: cls.label,
        weight: r[i],
        probs: r[i] >= 0.005 ? [1] : null,
        combos: [],
      };
    });
    aggregate = [1];
    totalCombos = w;
    gridTitle = `${who} range to the flop · ${w.toFixed(0)} combos`;
  }

  /* ---- stats + notices ---- */
  const potPre = Object.values(contrib).reduce((s, v) => s + v, 0);
  const sc =
    phase === "post" && cur ? streetContrib(cur.sol, cur.tokens) : [0, 0];
  const pot =
    phase === "post" && cur
      ? cur.sol.sol.spot.pot + sc[0] + sc[1]
      : spot
        ? spot.pot
        : potPre;
  const stack =
    phase === "post" && cur
      ? cur.sol.sol.spot.stack - Math.max(...sc)
      : spot
        ? spot.stack
        : null;
  const toCall = phase === "pre" && pNode ? toCallAt(tree, pre, pNode) : 0;
  const freq =
    pre.length > 0 && pReach ? lineFrequency(tree, pre, pReach) : null;
  const street =
    phase === "post" && cur
      ? STREET_NAME[boardLen]
      : phase === "pick"
        ? "Flop (deal)"
        : "Preflop";
  const resolved = streets.length > 1;

  // The approximation warning stays up for the whole hand, next to (not
  // instead of) the regular notice.
  const approxNotice =
    phase === "post" && flopApprox && streets[0]
      ? {
          text: `${boardCards(flopApprox).join(" ")} isn't solved for this pot yet, so this shows the nearest solved texture, ${boardCards(streets[0].sol.sol.flop).join(" ")}. It's an approximation; later streets inherit it.`,
          warn: true,
        }
      : null;
  let notice: { text: string; warn?: boolean } | null = null;
  if (pDecision && !pDecision.trained)
    notice = {
      text: "The solved strategy never takes this line, so there is no meaningful strategy here. Go back a step.",
    };
  else if (pNode?.rare && phase === "pre")
    notice = {
      text: "Rare line: some player takes it with under 0.01% of hands; the strategy rests on little data.",
      warn: true,
    };
  else if (pState.kind === "won")
    notice = { text: `Everyone folds — ${pState.winner} wins the pot.` };
  else if (pState.kind === "allin")
    notice = { text: "All-in and called preflop — showdown." };
  else if (pState.kind === "unknown")
    notice = { text: "This line isn't in the exported solution." };
  else if (phase === "post" && !solving && sState?.kind === "fold")
    notice = { text: `${posNames[sState.winner]} wins the pot.` };
  else if (
    phase === "post" &&
    !solving &&
    sState?.kind === "street-over" &&
    (sState.allIn || boardLen === 5)
  )
    notice = {
      text: sState.allIn
        ? "All-in and called — the rest runs out."
        : "River action closed — showdown.",
    };

  const openers = tree.data.positions.slice(0, -1);
  const firstIn =
    pre.every((t) => t.endsWith(":f")) && phase === "pre" ? pre.length : -1;

  return (
    <div className="h-[calc(100dvh-var(--header-h))] flex flex-col bg-line gap-px">
      {/* Market-style header */}
      <div className="shrink-0 bg-surface-1 h-14 px-4 flex items-center gap-7">
        <div className="flex flex-col leading-tight">
          <span className="text-[15px] font-semibold text-ink">6-max Cash</span>
          <Label>100bb · NL Hold&apos;em</Label>
        </div>
        <Stat label="Street" value={street} />
        <Stat label="Pot" value={`${fmt(pot)} bb`} />
        {stack !== null && (
          <Stat label="Eff. stack" value={`${fmt(stack)} bb`} />
        )}
        {toCall > 0 && pNode?.actions.includes("c") && (
          <Stat label="To call" value={`${fmt(toCall)} bb`} />
        )}
        {freq !== null && freq > 0 && (
          <Stat
            label="Line freq"
            value={`${freq < 0.001 ? "<0.1" : (freq * 100).toFixed(1)}%`}
            title="How often this exact preflop line happens, as a share of all deals"
          />
        )}
        {phase === "post" && cur && (
          <Stat
            label={resolved ? "Exploitability · re-solved" : "Exploitability"}
            value={`${cur.sol.sol.exploitability_pct_pot.toFixed(2)}% pot`}
            title="Exact exploitability of the current street's solution: what a perfect opponent could win against it, as a share of the pot. Lower is better. Turns and rivers are re-solved in your browser from the previous street's ranges."
          />
        )}
        <div className="ml-auto flex items-center gap-1">
          <Label className="mr-1">Start</Label>
          {openers.map((p, i) => (
            <button
              key={p}
              type="button"
              onClick={() => startAt(p)}
              aria-pressed={firstIn === i}
              className={`font-mono text-[11px] px-2 py-1 rounded-chip outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                firstIn === i
                  ? "bg-accent/15 text-accent"
                  : "text-ink-2 hover:text-ink hover:bg-surface-2"
              }`}
            >
              {p}
            </button>
          ))}
          <span className="w-px h-5 bg-line mx-2" />
          <TermButton onClick={back} disabled={pre.length === 0}>
            {solving ? "Cancel" : "Back"}
          </TermButton>
          <TermButton onClick={reset} disabled={pre.length === 0}>
            Reset
          </TermButton>
        </div>
      </div>

      <div className="shrink-0">
        <ActionLine items={items} current={current} />
      </div>

      {approxNotice && (
        <div
          role="alert"
          className="shrink-0 px-4 py-2 text-[12px] bg-warn/10 text-warn"
        >
          {approxNotice.text}
        </div>
      )}
      {notice && (
        <div
          role={notice.warn ? "alert" : "status"}
          className={`shrink-0 px-4 py-2 text-[12px] ${notice.warn ? "bg-warn/10 text-warn" : "bg-surface-1 text-ink-2"}`}
        >
          {notice.text}
        </div>
      )}

      {/* Main: grid | strategy + hand. Hover state lives inside StudyBody so
          moving over the grid doesn't re-render the whole app. */}
      <StudyBody
        gridTitle={
          gridTitle ||
          (solving ? `Solving the ${solving.street.toLowerCase()}…` : "Range")
        }
        gridRight={
          phase === "pick" || canDeal || solving ? (
            <span className="flex gap-1">
              {[0, 1].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setRangeSide(s as 0 | 1)}
                  aria-pressed={rangeSide === s}
                  className={`px-2 rounded-chip ${rangeSide === s ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink"}`}
                >
                  {posNames[s]}
                </button>
              ))}
            </span>
          ) : undefined
        }
        cells={cells}
        actions={gridActions}
        aggregate={aggregate}
        totalCombos={totalCombos}
        equity={
          solving
            ? {
                waiting: `Waiting for the ${solving.street.toLowerCase()} re-solve…`,
              }
            : equityKey && equity?.key === equityKey
              ? equity.curves
                ? {
                    series: equity.curves.map((curve, p) => ({
                      name: posNames[p],
                      color: EQ_COLORS[p],
                      curve,
                    })),
                  }
                : { error: equity.error }
              : equityKey
                ? {}
                : null
        }
      />

      {/* Status bar */}
      <footer className="shrink-0 h-7 bg-surface-1 px-4 flex items-center gap-4 font-mono text-[10px] text-ink-3">
        <span className="flex items-center gap-1.5 text-accent">
          <span className="w-1.5 h-1.5 rounded-full bg-accent" />
          CFR
        </span>
        <span>
          Preflop: 169 classes · {tree.data.iterations.toLocaleString()} it ·
          NashConv {tree.data.nashConvBB.toFixed(5)} bb · equity-realization
          model
        </span>
        {phase === "post" && cur && (
          <span>Tree: {describeBetTree(cur.sol.sol.bet_tree)}</span>
        )}
        {resolved && <span>Turn/river re-solved in browser (WASM)</span>}
        <span className="ml-auto">Fill height = share of hand in range</span>
      </footer>
    </div>
  );
}

function StudyBody({
  gridTitle,
  gridRight,
  cells,
  actions,
  aggregate,
  totalCombos,
  equity,
}: {
  gridTitle: string;
  gridRight?: React.ReactNode;
  cells: GridCell[];
  actions: GridAction[];
  aggregate: number[];
  totalCombos: number;
  /** null: no board yet (preflop); {}: computing; else series, error or a wait note */
  equity: { series?: EquitySeries[]; error?: string; waiting?: string } | null;
}) {
  const focus = useFocusCell();
  const [hoverAction, setHoverAction] = useState<number | null>(null);
  // A new node remounts the rows (no mouseleave/blur fires), and touch taps
  // never send mouseleave: clear the filter whenever the actions change.
  const actionKey = actions.map((a) => a.token).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset keyed on the action set
  useEffect(() => setHoverAction(null), [actionKey]);
  const active =
    hoverAction !== null && hoverAction < actions.length ? hoverAction : null;
  const detail = cells.find((c) => c.label === focus.focus);
  // Hovering an action in the strategy table filters the grid to it: each
  // cell keeps only that action's share, so its fill width = how often the
  // hand takes the action.
  const shown =
    active === null
      ? cells
      : cells.map((c) => ({
          ...c,
          probs: c.probs ? c.probs.map((p, i) => (i === active ? p : 0)) : null,
        }));
  return (
    <div className="flex-1 min-h-0 flex gap-px">
      <Panel
        className="h-full aspect-square shrink-0 max-w-[60%]"
        title={
          active === null
            ? gridTitle
            : `${gridTitle} · showing ${actions[active].name}`
        }
        right={gridRight}
      >
        {cells.length > 0 ? (
          <div className="h-full p-3">
            <RangeGrid
              cells={shown}
              actions={actions}
              focus={focus.focus}
              pinned={focus.pinned}
              onHover={focus.setHover}
              onPin={focus.togglePin}
            />
          </div>
        ) : (
          <p className="p-4 text-[12px] text-ink-3">
            No strategy to show here — use Back or pick another line.
          </p>
        )}
      </Panel>
      <div className="flex-1 min-w-[300px] max-w-[420px] flex flex-col gap-px min-h-0">
        <Panel
          className="shrink-0"
          title="Strategy"
          right={cells.length ? `${totalCombos.toFixed(0)} combos` : undefined}
        >
          {cells.length > 0 ? (
            <StrategyBook
              actions={actions}
              aggregate={aggregate}
              totalCombos={totalCombos}
              hovered={active}
              onHover={setHoverAction}
            />
          ) : (
            <p className="px-3 py-3 text-[12px] text-ink-3">—</p>
          )}
        </Panel>
        <Panel
          className="flex-1"
          title="Equity"
          right={equity?.series ? "vs opponent range" : undefined}
        >
          {equity === null ? (
            <p className="px-3 py-3 text-[12px] text-ink-3">
              Equity curves appear once a board is dealt.
            </p>
          ) : equity.waiting ? (
            <p className="px-3 py-3 text-[12px] text-ink-3">{equity.waiting}</p>
          ) : equity.error ? (
            <p className="px-3 py-3 text-[12px] text-warn">
              Couldn&apos;t compute equity: {equity.error}
            </p>
          ) : equity.series ? (
            <EquityChart series={equity.series} />
          ) : (
            <p className="px-3 py-3 text-[12px] text-ink-3">
              Computing range equity…
            </p>
          )}
        </Panel>
      </div>
      <Panel
        className="flex-1 min-w-[280px]"
        title={active !== null && !detail ? "Hands" : "Hand"}
      >
        {active !== null && !detail ? (
          <ActionHands cells={cells} action={actions[active]} index={active} />
        ) : (
          <HandDetail cell={detail} actions={actions} />
        )}
      </Panel>
    </div>
  );
}

function TermButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="font-mono text-[11px] uppercase tracking-[0.08em] px-2.5 py-1 rounded-chip border border-line-strong text-ink-2 hover:text-ink hover:bg-surface-2 disabled:opacity-35 disabled:pointer-events-none outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {children}
    </button>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-[calc(100dvh-var(--header-h))] flex items-center justify-center text-[13px] text-ink-2">
      {children}
    </div>
  );
}
