"use client";

/**
 * One continuous study line, preflop through the river:
 * walk preflop (or jump straight to any heads-up pot with the spot picker);
 * when the hand reaches the flop, deal any flop. Flops in the precomputed
 * library load instantly; every other flop, in every pot, is solved in the
 * browser (WASM, multithreaded when the page is cross-origin isolated). When
 * a street's action closes, deal the next card and it is re-solved the same
 * way. Rewind from any card.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActionHands,
  ActionLine,
  EquityChart,
  type EquitySeries,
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
  indexSolution,
  loadIndex,
  loadSolution,
  postflopGrid,
  reachAlong as postReach,
  stateAt as postState,
  rangeStats,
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
  canonicalize,
  loadFlopTable,
  relabelSolution,
  suitMapBetween,
} from "@/lib/gto/flops";
import {
  BuildFlopDialog,
  CommonFlopsDialog,
} from "@/components/study/FlopDialogs";
import { type EquityCurve, equityCurve } from "@/lib/gto/equity-chart";
import {
  type AllInStats,
  calledAllInStats,
  facingAllInStats,
} from "@/lib/gto/allin-ev";
import {
  type EquityOutput,
  SolveCancelled,
  type SolvePlan,
  rangeEquityInBrowser,
  solveInBrowser,
} from "@/lib/gto/solver-client";
import {
  flopCacheKey,
  loadFlopSolve,
  saveFlopSolve,
} from "@/lib/gto/solve-cache";
import {
  COMBO_STRINGS,
  type SolveSpec,
  cardInt,
  cardStr,
  comboIndex,
  flopSpec,
  nextStreetSpec,
  solutionFrom,
  toSolution,
} from "@/lib/gto/streets";
import { FLOP_TREES } from "@/lib/gto/trees";
import { spotRanges } from "@/lib/gto/practical";
import { describeLine, validLine } from "@/lib/gto/preflop";

const CLASSES = handClasses();
const STREET_NAME: Record<number, string> = {
  3: "Flop",
  4: "Turn",
  5: "River",
};
/** Re-solves stop at this exploitability (% of pot) or 400 iterations. */
const RESOLVE_TARGET = 0.5;
/** Browser flop solves stop here (or at 500 iterations, or when stopped). */
const FLOP_TARGET = 0.5;
/** Equity chart series colours: validated with the dataviz palette checker
 * (dark surface #0f1a1f: lightness band, CVD ΔE 13.1, contrast >= 3:1). */
const EQ_COLORS = ["#cf7a33", "#2fa999"] as const; // OOP, IP
/** A postflop range under this many combos gets a rare-line warning. */
const RARE_COMBOS = 0.5;
/** Single "in range" action for range-only grids. Muted mint: presence, not an action. */
const PRESENCE: GridAction = {
  token: "in",
  name: "In range",
  color: "color-mix(in srgb, var(--color-accent) 45%, var(--color-surface-2))",
};

interface Street {
  sol: IndexedSolution;
  tokens: string[];
  /** solved in this browser (not loaded from the library) */
  browser?: boolean;
}

interface Solving {
  street: string;
  card: string;
  iteration: number;
  pctPot: number | null;
  target: number;
  plan?: SolvePlan;
  error?: string;
  /** the root decision's strategy so far (root node only, no EVs) */
  preview?: IndexedSolution;
}

function fmtBytes(b: number): string {
  return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`;
}

/** Items in a line: preflop actions, then each street's board and actions. */
function lineLength(pre: string[], streets: Street[]): number {
  return streets.reduce((n, s) => n + 1 + s.tokens.length, pre.length);
}

/** The first `n` items of a line (null: all of it). */
function viewAt(
  linePre: string[],
  lineStreets: Street[],
  n: number | null,
): { pre: string[]; streets: Street[] } {
  if (n === null) return { pre: linePre, streets: lineStreets };
  if (n <= linePre.length) return { pre: linePre.slice(0, n), streets: [] };
  let k = n - linePre.length;
  const streets: Street[] = [];
  for (const s of lineStreets) {
    if (k <= 0) break;
    k -= 1; // the board
    const t = Math.min(k, s.tokens.length);
    streets.push(
      t === s.tokens.length ? s : { ...s, tokens: s.tokens.slice(0, t) },
    );
    k -= t;
  }
  return { pre: linePre, streets };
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
  // The line: every action and card so far. `cursor` is how many of its
  // items are on screen (null = all): going back moves the cursor and keeps
  // the rest of the line until a different choice replaces it or Undo.
  const [linePre, setLinePre] = useState<string[]>([]);
  // `flop` is the library file to load; `flopWanted` the user's own board
  // when it's a suit relabelling of that file. Flops not in the library are
  // solved in the browser (solveFlop) and don't use these.
  const [flop, setFlop] = useState<string | null>(null);
  const [flopWanted, setFlopWanted] = useState<string[] | null>(null);
  const [flopDialog, setFlopDialog] = useState<"build" | "common" | null>(null);
  const [flopSubset, setFlopSubset] = useState<string[] | null>(null);
  const [flopSubsetError, setFlopSubsetError] = useState(false);
  const [flopError, setFlopError] = useState<string | null>(null);
  const [lineStreets, setLineStreets] = useState<Street[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const lineLen = lineLength(linePre, lineStreets);
  const { pre, streets } = useMemo(
    () => viewAt(linePre, lineStreets, cursor),
    [linePre, lineStreets, cursor],
  );
  const [solving, setSolving] = useState<Solving | null>(null);
  const cancelSolve = useRef<(() => void) | null>(null);
  const finishSolve = useRef<(() => void) | null>(null);
  // Flops solved in this session, by the same key as the stored solves
  // (solve-cache.ts): rewinding to a flop (or dealing an isomorphic one)
  // doesn't solve it again.
  const solvedFlops = useRef(new Map<string, IndexedSolution>());
  /** Bumped by every stopSolve, so a stored-solve lookup that comes back
   * after the user moved on is ignored. */
  const flopRequest = useRef(0);
  const [rangeSide, setRangeSide] = useState<0 | 1>(0);
  // While solving, the grid shows the strategy so far unless the user
  // picked a player's range instead; each new solve starts on the strategy.
  const [watchPreview, setWatchPreview] = useState(true);

  useEffect(() => {
    loadPreflopTree()
      .then(setTree)
      .catch(() => setFailed(true));
    loadIndex()
      .then(setIndex)
      .catch(() => setIndexFailed(true));
  }, []);

  // A `?line=UTG:f HJ:r2.5 ...` link opens at that preflop line (the part
  // of it the solved tree has), once, when the tree loads.
  useEffect(() => {
    if (!tree) return;
    const param = new URLSearchParams(window.location.search).get("line");
    if (!param) return;
    const line = validLine(tree, param.split(" ").filter(Boolean));
    if (line.length) setLinePre(line);
  }, [tree]);

  const pState = useMemo(
    () => (tree ? preState(tree, pre) : null),
    [tree, pre],
  );
  const spot = pState?.kind === "flop" ? pState.spot : null;
  // The line's own pot (not the one on screen): the library flop belongs to it.
  const lineSpot = useMemo(() => {
    if (!tree) return null;
    const st = preState(tree, linePre);
    return st.kind === "flop" ? st.spot : null;
  }, [tree, linePre]);
  const spotFlops = useMemo(
    () => (spot ? index.filter((e) => e.spot === spot.id) : []),
    [index, spot],
  );

  // Load the chosen library flop; ignore responses for a flop the user left.
  // Only when a library file is chosen: clearing `flop` (e.g. to solve one in
  // the browser) must not wipe streets or errors set alongside it.
  useEffect(() => {
    if (!lineSpot || !flop) return;
    setLineStreets([]);
    setFlopError(null);
    let stale = false;
    loadSolution(lineSpot.id, flop)
      .then((s) => {
        if (stale) return;
        const shown = flopWanted
          ? relabelSolution(s, suitMapBetween(boardCards(flop), flopWanted))
          : s;
        setLineStreets([{ sol: shown, tokens: [] }]);
      })
      .catch((e) => !stale && setFlopError(String(e)));
    return () => {
      stale = true;
    };
  }, [lineSpot, flop, flopWanted]);

  /** Pick a library flop (`wanted`: the user's cards, if a relabelling). */
  const chooseFlop = useCallback(
    (file: string | null, wanted: string[] | null = null) => {
      setFlop(file);
      setFlopWanted(wanted);
    },
    [],
  );

  const stopSolve = useCallback(() => {
    flopRequest.current++; // a pending stored-solve lookup is now stale
    cancelSolve.current?.();
    cancelSolve.current = null;
    finishSolve.current = null;
    setSolving(null);
  }, []);
  useEffect(() => () => cancelSolve.current?.(), []);

  /** Show the line up to item `n` (the decision it was taken at). */
  const goTo = useCallback(
    (n: number) => {
      stopSolve();
      setFlopError(null);
      setCursor(n >= lineLen ? null : n);
    },
    [stopSolve, lineLen],
  );
  /** Take the kept line's next item. */
  const stepForward = useCallback(() => {
    if (cursor === null) return;
    setCursor(cursor + 1 >= lineLen ? null : cursor + 1);
  }, [cursor, lineLen]);
  /** Make what's on screen the whole line (drop the kept rest). */
  const commitView = useCallback(() => {
    if (cursor === null) return;
    setLinePre(pre);
    setLineStreets(streets);
    setCursor(null);
    if (!streets.length) chooseFlop(null);
  }, [cursor, pre, streets, chooseFlop]);

  /** Solve `cards` for the current pot in the browser (or reuse a solve). */
  const solveFlop = useCallback(
    (cards: string[]) => {
      if (!spot || !tree) return;
      stopSolve();
      // A new flop replaces the old one (and anything kept after it) now,
      // not when its solve finishes.
      setLinePre(pre);
      setLineStreets([]);
      setCursor(null);
      chooseFlop(null);
      setFlopError(null);
      const { canon } = canonicalize(cards);
      const show = (s: IndexedSolution) => {
        const shown =
          s.sol.flop === cards.join("")
            ? s
            : relabelSolution(s, suitMapBetween(boardCards(s.sol.flop), cards));
        setLineStreets([{ sol: shown, tokens: [], browser: true }]);
      };
      const { ranges } = spotRanges(
        spot,
        preReach(tree, pre),
        tree.data.classes,
      );
      // Ranges depend on the preflop line, not only on the pot.
      const key = flopCacheKey({
        spot: spot.id,
        canon,
        pot: spot.pot,
        stack: spot.stack,
        ranges,
        target: FLOP_TARGET,
        trees: FLOP_TREES,
      });
      const known = solvedFlops.current.get(key);
      if (known) return show(known);
      let spec: SolveSpec;
      try {
        spec = flopSpec(spot, ranges, tree.data.classes, cards.join(""), {
          target_pct_pot: FLOP_TARGET,
        });
      } catch (e) {
        return setFlopError((e as Error).message);
      }
      const request = flopRequest.current;
      const startSolve = () => {
        const card = cards.join(" ");
        setSolving({
          street: "Flop",
          card,
          iteration: 0,
          pctPot: null,
          target: FLOP_TARGET,
        });
        const job = solveInBrowser(
          spec,
          (p) =>
            setSolving((s) =>
              s
                ? {
                    ...s,
                    iteration: p.iteration,
                    pctPot: p.pct_pot ?? s.pctPot,
                  }
                : s,
            ),
          {
            trees: FLOP_TREES,
            onPlan: (plan) => setSolving((s) => (s ? { ...s, plan } : s)),
            onPreview: (out) =>
              setSolving((s) =>
                s ? { ...s, preview: solutionFrom(spot, spec, out) } : s,
              ),
          },
        );
        let stoppedEarly = false;
        cancelSolve.current = job.cancel;
        finishSolve.current = () => {
          stoppedEarly = true;
          job.finish();
        };
        job.result
          .then((out) => {
            cancelSolve.current = null;
            finishSolve.current = null;
            const sol = solutionFrom(spot, spec, out);
            // Keep solves that ended on their own (target or iteration cap):
            // after "stop & show", picking the flop again solves it properly.
            if (!stoppedEarly) {
              solvedFlops.current.set(key, sol);
              void saveFlopSolve(key, sol.sol);
            }
            setSolving(null);
            show(sol);
          })
          .catch((e) => {
            if (e instanceof SolveCancelled) return; // user moved on
            setSolving((s) => (s ? { ...s, error: (e as Error).message } : s));
          });
      };
      // A flop solved before, in this or an earlier visit, loads instantly.
      loadFlopSolve(key).then((stored) => {
        if (request !== flopRequest.current) return; // user moved on
        if (!stored) return startSolve();
        const sol = indexSolution(stored);
        solvedFlops.current.set(key, sol);
        show(sol);
      });
    },
    [spot, tree, pre, stopSolve, chooseFlop],
  );

  /** Any 3 cards: the library file if this suit class is solved, else solve. */
  const dealAnyFlop = useCallback(
    (cards: string[]) => {
      if (!spot) return;
      setFlopDialog(null);
      // The kept line's own flop: step forward onto it.
      const lineFlop = cursor !== null ? lineStreets[0]?.sol.sol.flop : null;
      if (lineFlop && lineFlop === cards.join("")) return stepForward();
      const byCanon = new Map(
        spotFlops.map((e) => [canonicalize(boardCards(e.flop)).canon, e.flop]),
      );
      const exact = byCanon.get(canonicalize(cards).canon);
      if (exact) {
        stopSolve();
        setLinePre(pre);
        setLineStreets([]);
        setCursor(null);
        return chooseFlop(exact, cards);
      }
      solveFlop(cards);
    },
    [
      spot,
      spotFlops,
      chooseFlop,
      solveFlop,
      stopSolve,
      cursor,
      lineStreets,
      pre,
      stepForward,
    ],
  );
  const randomFlop = useCallback(() => {
    const picks: string[] = [];
    while (picks.length < 3) {
      const c = cardStr(Math.floor(Math.random() * 52));
      if (!picks.includes(c)) picks.push(c);
    }
    dealAnyFlop(picks);
  }, [dealAnyFlop]);
  // Load the representative flops when Common flops opens; a failure is
  // shown in the dialog and retried the next time it opens.
  useEffect(() => {
    if (flopDialog !== "common" || flopSubset) return;
    let stale = false;
    setFlopSubsetError(false);
    loadFlopTable()
      .then((t) => !stale && setFlopSubset(t.subset))
      .catch(() => !stale && setFlopSubsetError(true));
    return () => {
      stale = true;
    };
  }, [flopDialog, flopSubset]);
  const closeFlopDialog = useCallback(() => setFlopDialog(null), []);

  /** Jump straight to a heads-up pot: its preflop line, ready for a flop. */
  const goToSpot = useCallback(
    (id: string) => {
      const s = tree?.data.spots.find((x) => x.id === id);
      if (!s) return;
      stopSolve();
      setLinePre(s.path.split(" "));
      chooseFlop(null);
      setLineStreets([]);
      setCursor(null);
      setFlopError(null);
    },
    [tree, stopSolve, chooseFlop],
  );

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
  // Flop ranges for this pot: solved, or typical for a cold-caller
  // (practical.ts).
  const spotR = useMemo(
    () =>
      tree && spot && pReach
        ? spotRanges(spot, pReach, tree.data.classes)
        : null,
    [tree, spot, pReach],
  );
  // Pots whose flop uses a typical range, for the spot picker.
  const typicalSpots = useMemo(() => {
    if (!tree) return new Set<string>();
    return new Set(
      tree.data.spots
        .filter(
          (s) =>
            spotRanges(s, preReach(tree, s.path.split(" ")), tree.data.classes)
              .practical.length > 0,
        )
        .map((s) => s.id),
    );
  }, [tree]);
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
  // Range stats beside the equity chart (EV and EQR on browser-solved
  // streets only).
  const sStats = useMemo(
    () =>
      cur && sReach ? rangeStats(cur.sol, cur.tokens, sNode, sReach) : null,
    [cur, sNode, sReach],
  );
  const sInfo = useMemo(
    () => (cur && sNode ? actionInfo(cur.sol, cur.tokens, sNode) : []),
    [cur, sNode],
  );
  const boardLen = cur ? cur.sol.sol.flop.length / 2 : 0;
  // While a street solves: its first decision's strategy so far.
  const previewSol = solving && !solving.error ? solving.preview : undefined;
  const preview = useMemo(() => {
    const node = previewSol?.sol.nodes[0];
    if (!previewSol || !node) return null;
    return {
      player: node.player,
      grid: postflopGrid(previewSol, node, postReach(previewSol, [])),
      info: actionInfo(previewSol, [], node),
    };
  }, [previewSol]);
  const solveKey = solving ? `${solving.street} ${solving.card}` : null;
  useEffect(() => {
    if (solveKey) setWatchPreview(true);
  }, [solveKey]);
  const showPreview = preview !== null && watchPreview;

  // Range-vs-range equity at the current postflop line (computed in WASM).
  const equityKey =
    phase === "post" && cur && !solving
      ? `${cur.sol.sol.flop}|${streets.length}|${cur.tokens.join(" ")}`
      : null;
  const [equity, setEquity] = useState<{
    key: string;
    curves?: [EquityCurve, EquityCurve];
    /** exact EVs when only an all-in call is left (allin-ev.ts) */
    allIn?: [AllInStats | undefined, AllInStats | undefined];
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
      .then(async (out: EquityOutput) => {
        if (stale) return;
        const curves = [0, 1].map((p) =>
          equityCurve(out.hands[p], out.equity[p], weights[p], (c) =>
            displayCombo(COMBO_STRINGS[c]),
          ),
        ) as [EquityCurve, EquityCurve];
        setEquity({ key: equityKey, curves });
        const allIn = await allInEvs(cur, weights as [number[], number[]], out);
        if (!stale && allIn) setEquity({ key: equityKey, curves, allIn });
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
  /** Undo: remove the last action on screen, and anything kept after it. */
  const undo = useCallback(() => {
    if (solving) return stopSolve();
    if (cursor === null && flop && !lineStreets.length) return chooseFlop(null); // a library flop still loading
    const c = cursor ?? lineLen;
    if (c === 0) return;
    const v = viewAt(linePre, lineStreets, c - 1);
    setLinePre(v.pre);
    setLineStreets(v.streets);
    setCursor(null);
    setFlopError(null);
    if (!v.streets.length) chooseFlop(null);
  }, [
    solving,
    stopSolve,
    cursor,
    flop,
    lineStreets,
    lineLen,
    linePre,
    chooseFlop,
  ]);
  const reset = useCallback(() => {
    stopSolve();
    setLinePre([]);
    setLineStreets([]);
    setCursor(null);
    chooseFlop(null);
  }, [stopSolve, chooseFlop]);
  const startAt = useCallback(
    (pos: string) => {
      if (!tree) return;
      stopSolve();
      const order = tree.data.positions;
      setLinePre(order.slice(0, order.indexOf(pos)).map((p) => `${p}:f`));
      chooseFlop(null);
      setLineStreets([]);
      setCursor(null);
    },
    [tree, stopSolve, chooseFlop],
  );
  /** A preflop action: step forward if it's the kept line's, else replace. */
  const pickPre = useCallback(
    (tok: string) => {
      if (cursor !== null && linePre[pre.length] === tok) return stepForward();
      setLinePre([...pre, tok]);
      setLineStreets([]);
      setCursor(null);
      chooseFlop(null);
    },
    [cursor, linePre, pre, stepForward, chooseFlop],
  );
  /** The next item on the kept line, as the view one step ahead shows it. */
  const lineAhead = useMemo(
    () => (cursor === null ? null : viewAt(linePre, lineStreets, cursor + 1)),
    [cursor, linePre, lineStreets],
  );
  /** A postflop action: step forward if it's the kept line's, else replace. */
  const pickPost = useCallback(
    (t: string) => {
      const last = streets.length - 1;
      const ahead = lineAhead?.streets;
      if (
        ahead &&
        ahead.length === streets.length &&
        ahead[last].tokens.length === streets[last].tokens.length + 1 &&
        ahead[last].tokens.at(-1) === t
      )
        return stepForward();
      setLineStreets(
        streets.map((s, k) =>
          k === last ? { ...s, tokens: [...s.tokens, t] } : s,
        ),
      );
      setCursor(null);
    },
    [streets, lineAhead, stepForward],
  );
  /** The kept line's next action at this decision, if any. */
  const lineNextToken = useMemo(() => {
    if (!lineAhead) return undefined;
    if (lineAhead.pre.length > pre.length)
      return lineAhead.pre.at(-1)?.split(":")[1];
    const last = streets.length - 1;
    const ahead = lineAhead.streets;
    if (last >= 0 && ahead.length === streets.length)
      return ahead[last].tokens.at(-1);
    return undefined;
  }, [lineAhead, pre, streets]);

  /** Deal `card` after the current street closed and re-solve in the browser. */
  const deal = useCallback(
    (card: string) => {
      if (!cur) return;
      const ahead = lineAhead?.streets;
      if (
        ahead &&
        ahead.length === streets.length + 1 &&
        ahead[ahead.length - 1].sol.sol.flop === cur.sol.sol.flop + card
      )
        return stepForward();
      stopSolve();
      commitView();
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
          target: RESOLVE_TARGET,
          error: (e as Error).message,
        });
      }
      setSolving({
        street,
        card,
        iteration: 0,
        pctPot: null,
        target: RESOLVE_TARGET,
      });
      const job = solveInBrowser(
        spec,
        (p) =>
          setSolving((s) =>
            s
              ? { ...s, iteration: p.iteration, pctPot: p.pct_pot ?? s.pctPot }
              : s,
          ),
        {
          onPlan: (plan) => setSolving((s) => (s ? { ...s, plan } : s)),
          onPreview: (out) =>
            setSolving((s) =>
              s ? { ...s, preview: toSolution(cur.sol, spec, out) } : s,
            ),
        },
      );
      cancelSolve.current = job.cancel;
      finishSolve.current = job.finish;
      job.result
        .then((out) => {
          cancelSolve.current = null;
          finishSolve.current = null;
          setSolving(null);
          setLineStreets((ss) => [
            ...ss,
            { sol: toSolution(cur.sol, spec, out), tokens: [], browser: true },
          ]);
        })
        .catch((e) => {
          if (e instanceof SolveCancelled) return; // user moved on
          setSolving((s) => (s ? { ...s, error: (e as Error).message } : s));
        });
    },
    [cur, boardLen, stopSolve, lineAhead, streets, stepForward, commitView],
  );

  if (failed)
    return (
      <Centered>
        Couldn&apos;t load the preflop solution. Reload to try again.
      </Centered>
    );
  if (!tree || !pState) return <Centered>Loading solutions…</Centered>;

  /* ---- action line ---- */
  // Built from the whole line; items past the cursor are kept but dimmed.
  // Clicking a shown item goes back to its decision; a dimmed one jumps
  // forward through it.
  const shown = cursor ?? lineLen;
  const items: LineItem[] = [];
  const push = (it: LineItem) => {
    const i = items.length;
    const future = i >= shown;
    items.push({ ...it, future, onRewind: () => goTo(future ? i + 1 : i) });
  };
  linePre.forEach((t) => {
    const [who, act] = t.split(":");
    const tk = preTaken(act);
    push({ kind: "action", who, text: tk.text, color: tk.color });
  });
  const lineNames = lineSpot ? [lineSpot.oop, lineSpot.ip] : ["", ""];
  const posNames = spot ? [spot.oop, spot.ip] : ["", ""];
  lineStreets.forEach((st, si) => {
    const cards = boardCards(st.sol.sol.flop);
    const prevLen = si === 0 ? 0 : lineStreets[si - 1].sol.sol.flop.length / 2;
    push({
      kind: "board",
      street: STREET_NAME[cards.length],
      cards: cards.slice(prevLen),
    });
    st.tokens.forEach((t, i) => {
      const prefix = st.tokens.slice(0, i);
      const n = st.sol.nodes.get(prefix.join(" "));
      const a = n
        ? actionInfo(st.sol, prefix, n).find((x) => x.token === t)
        : undefined;
      push({
        kind: "action",
        who: n ? lineNames[n.player] : "?",
        text: a ? a.label.replace(/\s*\(.*\)$/, "") : t,
        color: a?.color,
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
        onPick={(a) => pickPre(`${pNode.position}:${a}`)}
        lineNext={lineNextToken}
      />
    );
  } else if (solving) {
    const isFlop = solving.street === "Flop";
    current = (
      <div className="px-3 py-1.5">
        {solving.error ? (
          <>
            <p
              className="text-[12px] leading-4 text-warn max-w-[440px] line-clamp-2"
              title={solving.error}
            >
              Couldn&apos;t solve the {solving.street.toLowerCase()} (
              {solving.card}): {solving.error}
            </p>
            {isFlop ? (
              <div className="mt-1.5 flex gap-1.5">
                <TermButton onClick={() => setFlopDialog("build")}>
                  Build a flop
                </TermButton>
                <TermButton onClick={() => setFlopDialog("common")}>
                  Common flops
                </TermButton>
              </div>
            ) : (
              cur && (
                <div className="mt-1 w-[400px]">
                  <CardPicker
                    size="xs"
                    dead={new Set(boardCards(cur.sol.sol.flop))}
                    onPick={deal}
                  />
                </div>
              )
            )}
          </>
        ) : (
          <SolveProgressBar
            street={`${solving.street} ${solving.card}`}
            iteration={solving.iteration}
            pctPot={solving.pctPot}
            target={solving.target}
            detail={
              solving.plan
                ? `${solving.plan.threads} thread${solving.plan.threads === 1 ? "" : "s"} · ${fmtBytes(solving.plan.bytes)} · ${describeBetTree(solving.plan.tree)}`
                : "Starting the solver…"
            }
            onFinish={
              solving.pctPot !== null
                ? () => finishSolve.current?.()
                : undefined
            }
          />
        )}
      </div>
    );
  } else if (phase === "pick" && spot) {
    current = (
      <div className="px-3 py-1.5 min-w-[220px] max-w-[420px]">
        <span className="block font-mono text-[10px] uppercase tracking-[0.12em] text-accent leading-4">
          Deal the flop
        </span>
        <div className="mt-1.5 flex items-center gap-1.5">
          <TermButton onClick={() => setFlopDialog("build")}>
            Build a flop
          </TermButton>
          <TermButton onClick={() => setFlopDialog("common")}>
            Common flops
          </TermButton>
          <TermButton onClick={randomFlop}>Random</TermButton>
        </div>
        {/* One line each, so the slot keeps its height. */}
        <p className="mt-1.5 text-[11px] leading-4 text-ink-3 truncate">
          {spotFlops.length > 0
            ? `${spotFlops.length} precomputed (instant); others solve in 1–3 min`
            : "Solved in your browser, usually in 1–3 min"}
        </p>
        {spot.rare && (
          <p className="text-[11px] leading-4 text-ink-2 truncate">
            Rare pot: its preflop ranges rest on little data
          </p>
        )}
        {indexFailed && (
          <p className="text-[11px] leading-4 text-ink-2 truncate">
            Flop library didn&apos;t load; flops still solve here
          </p>
        )}
        {flop && cursor === null && !lineStreets.length && !flopError && (
          <p className="text-[11px] leading-4 text-ink-3">Loading flop…</p>
        )}
        {flopError && (
          <p
            className="text-[11px] leading-4 text-warn truncate"
            title={flopError}
          >
            {flopError}
          </p>
        )}
      </div>
    );
  } else if (canDeal && cur) {
    current = (
      <div className="px-3 py-1.5">
        <span className="block font-mono text-[10px] uppercase tracking-[0.12em] text-accent leading-4">
          Deal the {STREET_NAME[boardLen + 1].toLowerCase()}
        </span>
        <div className="mt-1 w-[400px]">
          <CardPicker
            size="xs"
            dead={new Set(boardCards(cur.sol.sol.flop))}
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
        onPick={pickPost}
        lineNext={lineNextToken}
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
  } else if (preview && showPreview) {
    // Solving: the acting player's strategy so far, sharpening as it runs.
    gridActions = preview.info.map((a) => ({
      token: a.token,
      name: a.name,
      color: a.color,
    }));
    cells = preview.grid.cells;
    aggregate = preview.grid.aggregate;
    totalCombos = preview.grid.totalCombos;
    gridTitle = `${posNames[preview.player]} strategy so far`;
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
    const typical = spotR?.practical.find((x) => x.side === rangeSide);
    const r = spotR ? spotR.ranges[rangeSide] : pReach[who];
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
    gridTitle = `${who} range to the flop · ${w.toFixed(0)} combos${typical ? " · typical, not solved" : ""}`;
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
  const toCall =
    phase === "pre" && pNode
      ? toCallAt(tree, pre, pNode)
      : sNode
        ? Math.max(...sc) - sc[sNode.player]
        : 0;
  const freq =
    pre.length > 0 && pReach ? lineFrequency(tree, pre, pReach) : null;
  const street =
    phase === "post" && cur
      ? STREET_NAME[boardLen]
      : phase === "pick"
        ? "Flop (deal)"
        : "Preflop";
  const resolved = streets.length > 1;

  // A cold-caller's flop range is typical, not solved: say so for the whole
  // hand.
  const typicalNotice =
    spotR?.practical.length && (phase === "pick" || phase === "post")
      ? spotR.practical
          .map(
            (x) =>
              `${x.position} uses a typical range: ${x.text}. That range is not from the solver. The preflop model has no overcalls, so its cold-calls are distorted: it 3-bets strong hands and flats ${x.solvedCombos < 20 ? `almost nothing (${x.solvedCombos.toFixed(1)} combos)` : `only leftovers (${x.solvedCombos.toFixed(0)} combos)`}.`,
          )
          .join(" ")
      : null;
  // A postflop line one player reaches with almost no hands.
  const rareSide =
    phase === "post" && !solving && sStats
      ? (([0, 1] as const)
          .map((p) => ({ p, combos: sStats[p].combos }))
          .find((x) => x.combos < RARE_COMBOS) ?? null)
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
  else if (rareSide !== null)
    notice = {
      text: `Rare line: ${posNames[rareSide.p]} gets here with ${rareSide.combos < 0.1 ? "under 0.1" : rareSide.combos.toFixed(1)} combos, so the solver almost never plays it. The strategy rests on little data, and ${posNames[rareSide.p]}'s equity curve is just a few hands.`,
      warn: true,
    };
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
      <div className="shrink-0 bg-surface-1 h-14 px-4 flex items-center gap-5 xl:gap-7 whitespace-nowrap">
        <div className="hidden xl:flex flex-col leading-tight">
          <span className="text-[15px] font-semibold text-ink">6-max Cash</span>
          <Label>100bb · NL Hold&apos;em</Label>
        </div>
        <Stat label="Street" value={street} />
        <Stat label="Pot" value={`${fmt(pot)} bb`} />
        {stack !== null && (
          <Stat
            label="Eff. stack"
            value={stack > 1e-9 ? `${fmt(stack)} bb` : "All-in"}
          />
        )}
        {toCall > 0 &&
          (pNode?.actions.includes("c") || sNode?.actions.includes("c")) && (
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
            label={
              resolved
                ? "Exploitability · re-solved"
                : cur.browser
                  ? "Exploitability · solved here"
                  : "Exploitability"
            }
            value={`${cur.sol.sol.exploitability_pct_pot.toFixed(2)}% pot`}
            title="Exact exploitability of the current street's solution: what a perfect opponent could win against it, as a share of the pot. Lower is better. Turns and rivers are re-solved in your browser from the previous street's ranges."
          />
        )}
        <div className="ml-auto flex items-center gap-1">
          <SpotPicker
            spots={tree.data.spots}
            typical={typicalSpots}
            value={spot?.id ?? ""}
            onPick={goToSpot}
          />
          <span className="w-px h-5 bg-line mx-2" />
          <Label className="mr-1 hidden xl:inline">Start</Label>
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
          <TermButton onClick={undo} disabled={!solving && lineLen === 0}>
            {solving ? "Cancel" : "Undo"}
          </TermButton>
          <TermButton onClick={reset} disabled={lineLen === 0}>
            Reset
          </TermButton>
        </div>
      </div>

      <div className="shrink-0">
        <ActionLine items={items} current={current} />
      </div>

      {typicalNotice && (
        <div
          role="alert"
          className="shrink-0 px-4 py-2 text-[12px] bg-warn/10 text-warn"
        >
          {typicalNotice}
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
              {preview && (
                <button
                  type="button"
                  onClick={() => setWatchPreview(true)}
                  aria-pressed={showPreview}
                  className={`px-2 rounded-chip ${showPreview ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink"}`}
                >
                  Strategy
                </button>
              )}
              {[0, 1].map((s) => {
                const on = !showPreview && rangeSide === s;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      setRangeSide(s as 0 | 1);
                      setWatchPreview(false);
                    }}
                    aria-pressed={on}
                    className={`px-2 rounded-chip ${on ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink"}`}
                  >
                    {posNames[s]}
                  </button>
                );
              })}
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
                      stats: sStats?.[p] && {
                        ...sStats[p],
                        ...(sStats[p].ev === undefined && equity.allIn?.[p]),
                      },
                      role: p === 0 ? "OOP" : "IP",
                    })),
                  }
                : { error: equity.error }
              : equityKey
                ? {}
                : null
        }
      />

      {flopDialog === "build" && (
        <BuildFlopDialog
          onDeal={dealAnyFlop}
          onClose={closeFlopDialog}
          isInstant={(cards) => {
            const canon = canonicalize(cards).canon;
            return spotFlops.some(
              (e) => canonicalize(boardCards(e.flop)).canon === canon,
            );
          }}
        />
      )}
      {flopDialog === "common" && (
        <CommonFlopsDialog
          subset={flopSubset}
          failed={flopSubsetError}
          instant={spotFlops.map((e) => e.flop)}
          onDeal={dealAnyFlop}
          onClose={closeFlopDialog}
        />
      )}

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
        {phase === "post" && streets[0]?.browser && (
          <span>Flop solved in browser (WASM)</span>
        )}
        {resolved && <span>Turn/river re-solved in browser (WASM)</span>}
        <span className="ml-auto">Fill height = share of hand in range</span>
      </footer>
    </div>
  );
}

/** Per-combo (1326) array from the equity worker's per-hand output. */
function byCombo(hands: number[], values: number[]): number[] {
  const a = new Array(1326).fill(Number.NaN);
  hands.forEach((c, k) => {
    a[c] = values[k];
  });
  return a;
}

/**
 * Exact range EVs where only an all-in call is left: facing an all-in, or
 * after it is called. Covers points with no decision node (and files
 * solved without node EVs): a runout needs no solve.
 * Facing a shove it needs one more equity pass: the shover vs the calls.
 */
async function allInEvs(
  cur: { sol: IndexedSolution; tokens: string[] },
  weights: [number[], number[]],
  out: EquityOutput,
): Promise<[AllInStats | undefined, AllInStats | undefined] | null> {
  const s = cur.sol;
  const c = streetContrib(s, cur.tokens);
  const stack = s.sol.spot.stack;
  if (Math.max(...c) < stack - 1e-9) return null;
  const pot = s.sol.spot.pot + c[0] + c[1];
  const equity = [0, 1].map((p) => byCombo(out.hands[p], out.equity[p])) as [
    number[],
    number[],
  ];
  const state = postState(s, cur.tokens);
  if (state.kind === "street-over")
    return calledAllInStats(pot, weights, equity);
  if (state.kind !== "decision") return null;
  const node = state.node;
  const k = node.actions.indexOf("c");
  if (k < 0) return null;
  const caller = node.player as 0 | 1;
  const callProb = new Array(1326).fill(0);
  s.sol.hands[caller].forEach((h, i) => {
    callProb[comboIndex(cardInt(h.slice(0, 2)), cardInt(h.slice(2, 4)))] =
      node.strategy[k][i];
  });
  const calls = weights[caller].map((w, i) => w * callProb[i]);
  const vs = await rangeEquityInBrowser({
    board: s.sol.flop,
    oop: caller === 0 ? calls : weights[0],
    ip: caller === 1 ? calls : weights[1],
  });
  const shover = 1 - caller;
  return facingAllInStats({
    pot,
    toCall: Math.max(...c) - c[caller],
    caller,
    weights,
    callProb,
    equity,
    shoverVsCalls: byCombo(vs.hands[shover], vs.equity[shover]),
  });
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
        className="h-full aspect-square shrink-0 max-w-[min(60%,calc(100%-560px))]"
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
      <div className="flex-1 min-w-[300px] max-w-[420px] flex flex-col gap-px min-h-0 overflow-y-auto">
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
        className="flex-1 min-w-[260px]"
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

const POT_ORDER: Record<string, number> = { srp: 0, "3bp": 1, "4bp": 2 };
const POT_NAME: Record<string, string> = {
  srp: "single-raised",
  "3bp": "3-bet pot",
  "4bp": "4-bet pot",
};

/** Every heads-up pot the preflop solution reaches, grouped by position pair. */
function SpotPicker({
  spots,
  typical,
  value,
  onPick,
}: {
  spots: PreflopTree["data"]["spots"];
  /** pots whose flop uses a typical range (practical.ts) */
  typical: Set<string>;
  value: string;
  onPick: (id: string) => void;
}) {
  const groups = useMemo(() => {
    const order = ["UTG", "HJ", "CO", "BTN", "SB", "BB"];
    const by = new Map<string, typeof spots>();
    for (const s of spots) {
      // Earlier seat first: "UTG vs BB", "BTN vs SB", "SB vs BB".
      const pair = [s.oop, s.ip].sort(
        (a, b) => order.indexOf(a) - order.indexOf(b),
      );
      const k = `${pair[0]} vs ${pair[1]}`;
      by.set(k, [...(by.get(k) ?? []), s]);
    }
    return [...by.entries()]
      .sort(([a], [b]) => {
        const [a0, a1] = a.split(" vs ").map((p) => order.indexOf(p));
        const [b0, b1] = b.split(" vs ").map((p) => order.indexOf(p));
        return a0 - b0 || a1 - b1;
      })
      .map(([k, ss]) => ({
        label: k,
        spots: [...ss].sort(
          (x, y) =>
            POT_ORDER[x.pot_type] - POT_ORDER[y.pot_type] ||
            Number(x.rare) - Number(y.rare),
        ),
      }));
  }, [spots]);
  return (
    <label className="flex items-center gap-1.5">
      <Label className="hidden xl:inline">Spot</Label>
      <select
        value={value}
        onChange={(e) => e.target.value && onPick(e.target.value)}
        className="font-mono text-[11px] bg-surface-2 text-ink rounded-chip px-1.5 py-1 max-w-[180px] xl:max-w-[260px] outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <option value="">Choose a heads-up pot…</option>
        {groups.map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.spots.map((s) => (
              <option key={s.id} value={s.id}>
                {POT_NAME[s.pot_type] ?? s.pot_type} ·{" "}
                {describeLine(s.path.split(" "))}
                {typical.has(s.id)
                  ? " (typical range)"
                  : s.rare
                    ? " (rare)"
                    : ""}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

function TermButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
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
