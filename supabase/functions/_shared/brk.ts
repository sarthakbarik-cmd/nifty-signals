// Research only (owner 26 Dec 2026): the owner's own setup from marked charts. Rules fixed in RESEARCH_QUEUE.md before testing. Pure: no I/O, no orders.
//  A "red-green break": trend candle colour → one opposite candle → strong candle that closes beyond the opposite candle's body AND a level.
//  B "range breakout": strong candle that closes outside the range of the previous 6 candles.
// Decided on closed 15-min Nifty candles; entry at the open of the next candle; one trade per setup per day.
import type { Candle } from "./candles.ts";
import type { Side } from "./strategy.ts";
import { candleDate, candleSlot } from "./time.ts";
import { simulateHold } from "./trv2.ts";

export const BRK = { body: 0.6, buf: 5, rangeN: 6, rangeAtr: 2.5, gapAtr: 0.8, rr: 3, firstEntry: "09:45", lastEntry: "14:15" };
export interface Ind { e20: number[]; e50: number[]; atr: (number | null)[]; dir: number[] }
export interface Brk { setup: "A" | "B"; side: Side; i: number; b_time: string; entrySlot: string; stop: number; crossed: string[]; filter: boolean; gap: number }

const plus15 = (s: string) => { const m = +s.slice(0, 2) * 60 + +s.slice(3, 5) + 15; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

/** Setups on the closed candle `i`. `levels` = the day's fixed levels; the 09:15 candle's high/low are added here. */
export function brkAt(c: Candle[], i: number, ind: Ind, levels: { name: string; v: number }[]): Brk[] {
  const k = c[i], p = c[i - 1], day = candleDate(k.t), atr = ind.atr[i], out: Brk[] = [];
  if (!p || candleDate(p.t) !== day || !atr || k.h <= k.l || k.c === k.o) return out;
  const b_time = candleSlot(k.t), entrySlot = plus15(b_time);
  if (entrySlot < BRK.firstEntry || entrySlot > BRK.lastEntry) return out;
  const dir = k.c > k.o ? 1 : -1, side: Side = dir === 1 ? "CE" : "PE";
  if (Math.abs(k.c - k.o) / (k.h - k.l) < BRK.body || (k.c - ind.e20[i]) * dir <= 0) return out;
  const gap = (ind.e20[i] - ind.e50[i]) * dir / atr, filter = ind.dir[i] === dir && gap >= BRK.gapAtr;
  const base = { side, i, b_time, entrySlot, filter, gap: Math.round(gap * 100) / 100 };
  let f = i; while (f > 0 && candleDate(c[f - 1].t) === day) f--;
  // A: opposite candle before it, closed beyond its body, and a level crossed on the way
  if ((p.c - p.o) * dir < 0 && (k.c - p.o) * dir > 0) {
    const lv = [...levels, ...(i - f >= 1 ? [{ name: "FIRST-H", v: c[f].h }, { name: "FIRST-L", v: c[f].l }] : [])];
    const start = Math.min(k.o * dir, p.c * dir);
    const crossed = lv.filter((x) => start <= x.v * dir && (k.c - x.v) * dir > 0).map((x) => x.name);
    if (crossed.length) out.push({ setup: "A", ...base, crossed, stop: dir === 1 ? Math.min(p.l, k.l) - BRK.buf : Math.max(p.h, k.h) + BRK.buf });
  }
  // B: outside a tight range of the previous 6 candles of the same day
  if (i - f >= BRK.rangeN) {
    const r = c.slice(i - BRK.rangeN, i), hi = Math.max(...r.map((x) => x.h)), lo = Math.min(...r.map((x) => x.l));
    if (hi - lo <= BRK.rangeAtr * atr && (dir === 1 ? k.c > hi : k.c < lo)) out.push({ setup: "B", ...base, crossed: ["RANGE"], stop: dir === 1 ? k.l - BRK.buf : k.h + BRK.buf });
  }
  return out;
}
/** Stop, 1:3 target and risk for an entry price; null when the entry opens at or beyond the stop. */
export function brkPlan(side: Side, entry: number, stop: number) {
  const dir = side === "CE" ? 1 : -1, R = (entry - stop) * dir;
  return R > 0 ? { sl: stop, target: entry + dir * BRK.rr * R, R } : null;
}
export const BRK_VARIANTS = (["A", "B"] as const).flatMap((s) => [false, true].flatMap((f) => [false, true].map((trail) => ({ name: `${s}${f ? "F" : ""}_${trail ? "TR" : "T3"}`, setup: s, filter: f, trail }))));

export interface BrkTrade { variant: string; s: Brk; entry: number; R: number; sl: number; target: number; exit: string; price: number; status: string; pts: number }
/** One day's trades: for each variant the first signal that qualifies. `idxs` = positions of the day's candles in `c`. */
export function brkDay(c: Candle[], idxs: number[], ind: Ind, levels: { name: string; v: number }[], oneMin: Candle[]): BrkTrade[] {
  const sig = idxs.flatMap((i) => brkAt(c, i, ind, levels)), out: BrkTrade[] = [];
  for (const v of BRK_VARIANTS) {
    const s = sig.find((x) => x.setup === v.setup && (!v.filter || x.filter)); if (!s) continue;
    const k = oneMin.find((x) => candleSlot(x.t) >= s.entrySlot); if (!k) continue;
    const p = brkPlan(s.side, k.o, s.stop); if (!p) continue;
    const ex = simulateHold(s.side, k.o, p, oneMin, candleSlot(k.t), "15:15", { hold: null, trail: v.trail }); if (!ex) continue;
    out.push({ variant: v.name, s, entry: k.o, ...p, exit: ex.exit, price: ex.price, status: ex.status, pts: (ex.price - k.o) * (s.side === "CE" ? 1 : -1) });
  }
  return out;
}
