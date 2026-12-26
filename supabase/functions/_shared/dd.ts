// Research only (owner 26 Dec 2026): DD Nifty 4-indicator option buying setup. Rules fixed in RESEARCH_QUEUE.md before testing. Pure: no I/O, no orders.
import type { Candle } from "./candles.ts";
import { supertrendFull } from "./popbt.ts";
import type { Side } from "./strategy.ts";
import { candleDate, candleSlot } from "./time.ts";

export type Step = 1 | 2 | 3 | 4; // Supertrend · + RSI · + R1/S1 · + Bollinger
const mins = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
export const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** 5-min candles from 1-min ones, 09:15–15:29. `t` = start of the candle. */
export function bars5m(c1: Candle[]): Candle[] {
  const out: Candle[] = []; let key = "";
  for (const c of c1) {
    const m = mins(candleSlot(c.t)); if (m < 555 || m > 929) continue;
    const slot = hm(m - (m - 555) % 5), k = `${candleDate(c.t)}T${slot}:00+05:30`, cur = out[out.length - 1];
    if (cur && key === k) { cur.h = Math.max(cur.h, c.h); cur.l = Math.min(cur.l, c.l); cur.c = c.c; } else { out.push({ t: k, o: c.o, h: c.h, l: c.l, c: c.c }); key = k; }
  }
  return out;
}
/** Wilder RSI, the charting default. */
export function rsi(v: number[], n = 14): (number | null)[] {
  const out: (number | null)[] = v.map(() => null); let g = 0, l = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i] - v[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) out[i] = l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
  }
  return out;
}
/** Bollinger bands: simple average ± k population standard deviations. */
export function boll(v: number[], n = 20, k = 2): ({ up: number; lo: number } | null)[] {
  return v.map((_, i) => {
    if (i < n - 1) return null;
    const w = v.slice(i - n + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    return { up: m + k * sd, lo: m - k * sd };
  });
}
export interface DdInd { dir: number[]; line: number[]; rsi: (number | null)[]; bb: ({ up: number; lo: number } | null)[] }
export function ddInd(b: Candle[]): DdInd {
  // deno-lint-ignore no-explicit-any
  const st = supertrendFull(b as any, 10, 3), cl = b.map((x) => x.c);
  return { dir: st.dir, line: st.line, rsi: rsi(cl), bb: boll(cl) };
}
/** Are the step's conditions all true on closed candle i, on the Supertrend's side? */
export function ddOk(b: Candle[], i: number, x: DdInd, lv: { R1: number; S1: number }, step: Step): boolean {
  const up = x.dir[i] === 1, c = b[i].c, r = x.rsi[i], bb = x.bb[i];
  if (step >= 2 && (r == null || (up ? r <= 70 : r >= 30))) return false;
  if (step >= 3 && (up ? c <= lv.R1 : c >= lv.S1)) return false;
  if (step >= 4 && (!bb || (up ? c <= bb.up : c >= bb.lo))) return false;
  return true;
}
export interface DdTrade { side: Side; b_time: string; entry_time: string; exit_time: string; status: "FLIP" | "TIME"; entry: number; exit: number; pts: number; line: number; dist: number }
/** One day's trades for a step: enter in the minute after the signal candle, leave in the minute after a candle that turns the Supertrend, else 15:15. */
export function ddDay(b: Candle[], idx: number[], x: DdInd, lv: { R1: number; S1: number }, oneMin: Candle[], step: Step): DdTrade[] {
  const at = new Map(oneMin.map((c) => [candleSlot(c.t), c])), out: DdTrade[] = [];
  for (let p = 0; p < idx.length; p++) {
    const i = idx[p], end = mins(candleSlot(b[i].t)) + 5; // the candle closes here
    if (end > 870 || !ddOk(b, i, x, lv, step)) continue;
    const e = at.get(hm(end)); if (!e) continue;
    const d = x.dir[i]; let q = p + 1;
    while (q < idx.length && x.dir[idx[q]] === d && mins(candleSlot(b[idx[q]].t)) + 5 < 915) q++;
    const flip = q < idx.length && x.dir[idx[q]] !== d && mins(candleSlot(b[idx[q]].t)) + 5 < 915;
    const last = flip ? at.get(hm(mins(candleSlot(b[idx[q]].t)) + 5)) : at.get("15:14"); if (!last) break;
    out.push({ side: d === 1 ? "CE" : "PE", b_time: candleSlot(b[i].t), entry_time: hm(end), exit_time: flip ? candleSlot(last.t) : "15:15", status: flip ? "FLIP" : "TIME",
      entry: e.o, exit: flip ? last.o : last.c, pts: ((flip ? last.o : last.c) - e.o) * d, line: x.line[i], dist: (e.o - x.line[i]) * d });
    if (!flip) break;
    p = q - 1; // the candle that turned the Supertrend may itself be a signal for the other side
  }
  return out;
}
/** Strike whose premium is nearest `goal`, walking 50 points at a time from the money. `price` = premium of a strike or null. */
export async function strikeNear(atm: number, side: Side, goal: number, price: (strike: number) => Promise<number | null>, max = 16): Promise<number | null> {
  const p0 = await price(atm); if (p0 == null) return null;
  const itm = side === "CE" ? -50 : 50, step = p0 < goal ? itm : -itm; let best = atm, gap = Math.abs(p0 - goal);
  for (let k = 1; k <= max; k++) {
    const s = atm + step * k, p = await price(s); if (p == null) continue;
    if (Math.abs(p - goal) < gap) { best = s; gap = Math.abs(p - goal); }
    if (p0 < goal ? p >= goal : p <= goal) break;
  }
  return best;
}
