// Trend Rider v2 (owner, 2 Dec 2026 — research first, nothing live yet). Pure: no I/O.
// Same entry as Trend Rider (15-min pullback-in-trend setup, trigger = B high + 5 / B low − 5), plus:
//  • only WITH the 09:20 morning bias;
//  • stop-loss = just beyond the nearest level BEHIND the entry (B's extreme, CPR edges / pivot, R/S, PDH/PDL/PDC, opening range) − 5,
//    at least `minSl` points away; wider than `maxSl` (≈ ₹1,000 on 1 lot ATM) → skip;
//  • target = the next level AHEAD − 5, must be ≥ `minRR` × risk (no level ahead → 1.5 × risk);
//  • optional breakeven: once price is halfway to the target the stop moves to entry;
//  • time exit `hold` minutes after entry if neither stop nor target was hit; nothing held past 15:15.
// Exits are decided on the Nifty index (1-min candles; stop first when both in one minute); P&L comes from the option.
import type { Candle } from "./candles.ts";
import type { Levels } from "./levels.ts";
import type { Side } from "./strategy.ts";
import { candleSlot } from "./time.ts";

export interface V2Opts { hold: number; breakeven: boolean; maxSl: number; minSl: number; minRR: number; buf: number }
export const V2_DEFAULTS: V2Opts = { hold: 30, breakeven: true, maxSl: 30, minSl: 10, minRR: 1.2, buf: 5 };
export interface Lvl { name: string; v: number }
export interface V2Plan { sl: number; target: number; R: number; slName: string; tgName: string }

const r2 = (x: number) => Math.round(x * 100) / 100;
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** The day's level map: CPR, pivots, previous day, and the opening range (09:15–09:30) once known. */
export function dayLevels(lv: Levels, orH: number | null, orL: number | null): Lvl[] {
  const out: Lvl[] = [{ name: "R2", v: lv.R2 }, { name: "R1", v: lv.R1 }, { name: "PDH", v: lv.PDH }, { name: "TC", v: lv.TC }, { name: "P", v: lv.P },
    { name: "BC", v: lv.BC }, { name: "PDC", v: lv.PDC }, { name: "PDL", v: lv.PDL }, { name: "S1", v: lv.S1 }, { name: "S2", v: lv.S2 }];
  if (orH != null) out.push({ name: "OR-H", v: orH });
  if (orL != null) out.push({ name: "OR-L", v: orL });
  return out;
}

/** Level-based stop and target, or why the setup is skipped. */
export function planV2(side: Side, trigger: number, b: { h: number; l: number }, levels: Lvl[], o: V2Opts = V2_DEFAULTS): V2Plan | string {
  const up = side === "CE", dir = up ? 1 : -1;
  const behind = [...levels, { name: "candle", v: up ? b.l : b.h }].filter((x) => (up ? x.v < trigger : x.v > trigger))
    .sort((a, b2) => Math.abs(trigger - a.v) - Math.abs(trigger - b2.v));
  const slLvl = behind.find((x) => Math.abs(trigger - (x.v - dir * o.buf)) >= o.minSl);
  if (!slLvl) return "no level behind the entry for a stop";
  const sl = slLvl.v - dir * o.buf, R = Math.abs(trigger - sl);
  if (R > o.maxSl) return `SL too wide: ${slLvl.name} needs ${r2(R)} pts (max ${o.maxSl})`;
  const ahead = levels.filter((x) => (up ? x.v - o.buf > trigger : x.v + o.buf < trigger)).sort((a, b2) => Math.abs(a.v - trigger) - Math.abs(b2.v - trigger));
  if (!ahead.length) return { sl: r2(sl), target: r2(trigger + dir * 1.5 * R), R: r2(R), slName: slLvl.name, tgName: "1.5R (no level ahead)" };
  const t = ahead[0], target = t.v - dir * o.buf, reward = Math.abs(target - trigger);
  if (reward < o.minRR * R) return `no room: ${t.name} only ${r2(reward)} pts away (need ${r2(o.minRR * R)})`;
  return { sl: r2(sl), target: r2(target), R: r2(R), slName: slLvl.name, tgName: t.name };
}

export interface V2Exit { entry: string; exit: string; price: number; status: "SL" | "TARGET" | "BE" | "TIME" }
/** Trigger inside [fromSlot, toSlot); then stop / target / breakeven / time exit on 1-min index candles. */
export function simulateV2(side: Side, trigger: number, plan: V2Plan, oneMin: Candle[], fromSlot: string, toSlot: string, o: V2Opts = V2_DEFAULTS): V2Exit | null {
  const up = side === "CE";
  const win = oneMin.filter((c) => { const s = candleSlot(c.t); return s >= fromSlot && s < toSlot; });
  const ei = win.findIndex((c) => (up ? c.h >= trigger : c.l <= trigger));
  if (ei < 0) return null;
  const entry = candleSlot(win[ei].t), last = hhmm(Math.min(toMin(entry) + o.hold, toMin("15:15")));
  const rest = oneMin.filter((c) => { const s = candleSlot(c.t); return s >= entry && s <= last; });
  let sl = plan.sl, be = false;
  const half = trigger + (plan.target - trigger) / 2;
  for (const c of rest) {
    const s = candleSlot(c.t);
    if (s === last && s !== entry) return { entry, exit: s, price: c.o, status: "TIME" }; // out at the start of minute `hold`
    if (up ? c.l <= sl : c.h >= sl) return { entry, exit: s, price: sl, status: be ? "BE" : "SL" };
    if (up ? c.h >= plan.target : c.l <= plan.target) return { entry, exit: s, price: plan.target, status: "TARGET" };
    if (o.breakeven && !be && (up ? c.h >= half : c.l <= half)) { sl = trigger; be = true; } // from the next minute
  }
  const l = rest[rest.length - 1];
  return { entry, exit: l ? candleSlot(l.t) : entry, price: l ? l.c : trigger, status: "TIME" };
}

/** Research option A (3 Dec 2026): CURRENT stop/target, plus an optional time exit `hold` min after entry (null → 15:15)
 *  and an optional trailing stop (from +1R: stop to entry, then 1R behind the best price, effective from the next minute). */
export function simulateHold(side: Side, trigger: number, plan: { sl: number; target: number; R: number }, oneMin: Candle[], fromSlot: string, toSlot: string,
  o: { hold: number | null; trail: boolean }): V2Exit | { entry: string; exit: string; price: number; status: "TRAIL" } | null {
  const up = side === "CE", dir = up ? 1 : -1;
  const win = oneMin.filter((c) => { const s = candleSlot(c.t); return s >= fromSlot && s < toSlot; });
  const ei = win.findIndex((c) => (up ? c.h >= trigger : c.l <= trigger));
  if (ei < 0) return null;
  const entry = candleSlot(win[ei].t);
  const last = o.hold == null ? null : toMin(entry) + o.hold < toMin("15:15") ? hhmm(toMin(entry) + o.hold) : null;
  const rest = oneMin.filter((c) => { const s = candleSlot(c.t); return s >= entry && s < "15:15"; });
  let sl = plan.sl, trailed = false, best = trigger;
  for (const c of rest) {
    const s = candleSlot(c.t);
    if (last && s === last) return { entry, exit: s, price: c.o, status: "TIME" };
    if (up ? c.l <= sl : c.h >= sl) return { entry, exit: s, price: sl, status: trailed ? "TRAIL" : "SL" };
    if (up ? c.h >= plan.target : c.l <= plan.target) return { entry, exit: s, price: plan.target, status: "TARGET" };
    if (o.trail) {
      best = up ? Math.max(best, c.h) : Math.min(best, c.l);
      if (dir * (best - trigger) >= plan.R) { const n = best - dir * plan.R; if (up ? n > sl : n < sl) { sl = n; trailed = true; } }
    }
  }
  const l = rest[rest.length - 1];
  return { entry, exit: "15:15", price: l ? l.c : trigger, status: "TIME" };
}

/** Opening range high/low from 1-min candles 09:15–09:29. */
export function openingRange(oneMin: Candle[]): { h: number | null; l: number | null } {
  const r = oneMin.filter((c) => { const s = candleSlot(c.t); return s >= "09:15" && s < "09:30"; });
  return r.length ? { h: Math.max(...r.map((c) => c.h)), l: Math.min(...r.map((c) => c.l)) } : { h: null, l: null };
}
