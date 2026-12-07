/**
 * PokerStars hold'em cash hand histories (the text the client saves), parsed
 * into what the reviewer needs: who the hero is, their seat and cards, the
 * preflop line in the study page's token format, the board, and the hero's
 * net result in big blinds.
 *
 * Only No Limit Hold'em cash hands with a "Dealt to" line are kept;
 * tournaments, other games and hands the hero sat out are skipped and
 * counted. Amounts are parsed in the table's currency and converted to big
 * blinds.
 */

export interface ParsedHand {
  /** "pokerstars:<hand id>": the import key, so re-imports never duplicate */
  key: string;
  site: "pokerstars";
  id: string;
  /** as printed in the header, e.g. "2024/12/01 12:34:56 ET" */
  date: string;
  table: string;
  /** seats the table is built for (6-max: 6) and players dealt in */
  maxSeats: number;
  players: number;
  sb: number;
  bb: number;
  currency: string;
  hero: string;
  /** UTG, HJ, CO, BTN, SB, BB (fewer players: from the button backwards) */
  heroPos: string;
  heroCards: string;
  /** e.g. "Kh7d2c5s" (as far as it was dealt) */
  board: string;
  /** preflop actions as study tokens, e.g. ["UTG:f", "HJ:r2.5", ...] (bb) */
  preflop: string[];
  /** hero's net result for the hand, in bb */
  net: number;
  /** did the hand reach showdown with the hero still in? */
  showdown: boolean;
  /** effective stack at the start, in bb (hero vs the deepest other player) */
  effStack: number;
}

export interface ParseResult {
  hands: ParsedHand[];
  /** blocks that looked like hands but aren't reviewable (with a reason) */
  skipped: { id: string | null; reason: string }[];
}

const HEADER =
  /^PokerStars (?:Zoom )?Hand #(\d+):\s+Hold'em No Limit \(([^\d\s]*)([\d.,]+)\/[^\d\s]*([\d.,]+)(?:\s+(\w+))?\)\s+-\s+(.+)$/;
const OTHER_HEADER = /^PokerStars (?:Zoom )?(?:Hand|Game) #(\d+):/;
const TABLE =
  /^Table '([^']+)' (\d+)-max (?:\(Play Money\) )?Seat #(\d+) is the button/;
const SEAT =
  /^Seat (\d+): (.+?) \([^\d]*([\d.,]+) in chips\)( is sitting out)?/;

/** Positions by number of players, in order from the button. */
const POSITIONS: Record<number, string[]> = {
  2: ["SB", "BB"], // heads-up: the button posts the small blind
  3: ["BTN", "SB", "BB"],
  4: ["BTN", "SB", "BB", "CO"],
  5: ["BTN", "SB", "BB", "HJ", "CO"],
  6: ["BTN", "SB", "BB", "UTG", "HJ", "CO"],
};

const num = (s: string) => Number(s.replace(/,/g, ""));

/** Split a file into hand blocks (each starts at a PokerStars header). */
function blocks(text: string): string[][] {
  const out: string[][] = [];
  let cur: string[] | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, "").trimEnd();
    if (OTHER_HEADER.test(line)) {
      cur = [line];
      out.push(cur);
    } else if (cur && line) cur.push(line);
  }
  return out;
}

export function parsePokerStars(text: string): ParseResult {
  const hands: ParsedHand[] = [];
  const skipped: ParseResult["skipped"] = [];
  for (const lines of blocks(text)) {
    const id = lines[0].match(OTHER_HEADER)?.[1] ?? null;
    try {
      const h = parseHand(lines);
      if (typeof h === "string") skipped.push({ id, reason: h });
      else hands.push(h);
    } catch (e) {
      skipped.push({ id, reason: `unreadable: ${(e as Error).message}` });
    }
  }
  return { hands, skipped };
}

function parseHand(lines: string[]): ParsedHand | string {
  const head = lines[0].match(HEADER);
  if (!head) return "not a No Limit Hold'em cash hand";
  const [, id, sym, sbS, bbS, cur, date] = head;
  const sb = num(sbS);
  const bb = num(bbS);
  const table = lines[1]?.match(TABLE);
  if (!table) return "no table line";
  const maxSeats = Number(table[2]);
  const button = Number(table[3]);

  // Seats dealt in (sitting-out players aren't).
  const seats: { seat: number; name: string; stack: number }[] = [];
  let i = 2;
  for (; i < lines.length; i++) {
    const m = lines[i].match(SEAT);
    if (!m) break;
    if (!m[4]) seats.push({ seat: Number(m[1]), name: m[2], stack: num(m[3]) });
  }
  const n = seats.length;
  if (!POSITIONS[n]) return `${n} players dealt in`;
  // Order from the button: the button seat, or the first seat after it.
  seats.sort((a, b) => a.seat - b.seat);
  let b0 = seats.findIndex((s) => s.seat >= button);
  if (b0 < 0) b0 = 0;
  if (seats[b0].seat !== button) b0 = (b0 - 1 + n) % n; // dead button
  const pos = new Map<string, string>();
  POSITIONS[n].forEach((p, k) => {
    pos.set(seats[(b0 + k) % n].name, p);
  });

  // Longest names first, so "Bob 2" isn't read as "Bob".
  const names = seats.map((s) => s.name).sort((a, b) => b.length - a.length);
  const who = (line: string) => names.find((nm) => line.startsWith(`${nm}: `));

  let hero: string | null = null;
  let heroCards = "";
  let board = "";
  let street = "preflop";
  let showdown = false;
  // Chips each player has put in on the current street, and in total.
  let streetIn = new Map<string, number>();
  const totalIn = new Map<string, number>();
  const collected = new Map<string, number>();
  const folded = new Set<string>();
  const preflop: string[] = [];
  const put = (name: string, to: number) => {
    const before = streetIn.get(name) ?? 0;
    streetIn.set(name, to);
    totalIn.set(name, (totalIn.get(name) ?? 0) + (to - before));
  };
  const toBB = (x: number) => Math.round((x / bb) * 100) / 100;

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("*** SUMMARY ***")) break;
    const st = line.match(/^\*\*\* (FLOP|TURN|RIVER|SHOW DOWN) \*\*\*(.*)$/);
    if (st) {
      if (st[1] === "SHOW DOWN") showdown = true;
      else {
        street = st[1].toLowerCase();
        streetIn = new Map();
        board = [...st[2].matchAll(/[2-9TJQKA][shdc]/g)]
          .map((m) => m[0])
          .join("");
      }
      continue;
    }
    const dealt = line.match(
      /^Dealt to (.+?) \[([2-9TJQKA][shdc]) ([2-9TJQKA][shdc])\]/,
    );
    if (dealt) {
      hero = dealt[1];
      heroCards = dealt[2] + dealt[3];
      continue;
    }
    const ret = line.match(
      /^Uncalled bet \([^\d]*([\d.,]+)\) returned to (.+)$/,
    );
    if (ret) {
      const name = ret[2];
      totalIn.set(name, (totalIn.get(name) ?? 0) - num(ret[1]));
      streetIn.set(name, (streetIn.get(name) ?? 0) - num(ret[1]));
      continue;
    }
    const col = line.match(
      /^(.+?) collected [^\d]*([\d.,]+) from (?:side |main )?pot/,
    );
    if (col && names.includes(col[1])) {
      collected.set(col[1], (collected.get(col[1]) ?? 0) + num(col[2]));
      continue;
    }
    const name = who(line);
    if (!name) continue;
    const act = line.slice(name.length + 2);
    const p = pos.get(name) ?? "?";
    // The amount after an action word, e.g. "calls $0.75" -> 0.75.
    const amt = (re: RegExp): number | null => {
      const m = act.match(re);
      return m ? num(m[1]) : null;
    };
    const sbPost = amt(/^posts small blind [^\d]*([\d.,]+)/);
    const bbPost = amt(/^posts big blind [^\d]*([\d.,]+)/);
    const dead = amt(/^posts small & big blinds [^\d]*([\d.,]+)/);
    const ante = amt(/^posts the ante [^\d]*([\d.,]+)/);
    const call = amt(/^calls [^\d]*([\d.,]+)/);
    const bet = amt(/^bets [^\d]*([\d.,]+)/);
    const raiseTo = amt(/^raises [^\d]*[\d.,]+ to [^\d]*([\d.,]+)/);
    if (sbPost !== null) put(name, sbPost);
    else if (bbPost !== null) put(name, bbPost);
    else if (dead !== null) {
      // Dead small blind: only the big blind's part counts toward calls.
      put(name, bb);
      totalIn.set(name, (totalIn.get(name) ?? 0) + (dead - bb));
    } else if (ante !== null)
      totalIn.set(name, (totalIn.get(name) ?? 0) + ante);
    else if (act.startsWith("folds")) {
      folded.add(name);
      if (street === "preflop") preflop.push(`${p}:f`);
    } else if (act.startsWith("checks")) {
      if (street === "preflop") preflop.push(`${p}:c`);
    } else if (call !== null) {
      put(name, (streetIn.get(name) ?? 0) + call);
      if (street === "preflop") preflop.push(`${p}:c`);
    } else if (bet !== null) {
      put(name, (streetIn.get(name) ?? 0) + bet);
    } else if (raiseTo !== null) {
      put(name, raiseTo);
      if (street === "preflop")
        preflop.push(`${p}:${/all-in/.test(act) ? "a" : "r"}${toBB(raiseTo)}`);
    }
  }

  if (!hero) return "no hero cards (observed or sat out)";
  const heroPos = pos.get(hero);
  if (!heroPos) return "hero not dealt in";
  const net = (collected.get(hero) ?? 0) - (totalIn.get(hero) ?? 0);
  const heroStack = seats.find((s) => s.name === hero)?.stack ?? 0;
  const deepest = Math.max(
    0,
    ...seats.filter((s) => s.name !== hero).map((s) => s.stack),
  );
  return {
    key: `pokerstars:${id}`,
    site: "pokerstars",
    id,
    date,
    table: table[1],
    maxSeats,
    players: n,
    sb,
    bb,
    currency: cur ?? (sym === "$" ? "USD" : sym || "chips"),
    hero,
    heroPos,
    heroCards,
    board,
    preflop,
    net: Math.round((net / bb) * 100) / 100,
    showdown: showdown && !folded.has(hero),
    effStack: toBB(Math.min(heroStack, deepest)),
  };
}
