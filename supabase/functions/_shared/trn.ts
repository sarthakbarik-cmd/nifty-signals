// Research only (owner 30 Dec 2026): Trend Rider with and without the room rule, 60 minutes or held for the trend. Rules fixed in RESEARCH_QUEUE.md before testing. Pure: no I/O, no orders.
import { planFor } from "./backtest.ts";
import type { Candle } from "./candles.ts";
import type { LevelsDoc } from "./jobs.ts";
import { evaluateSetup, type Side, type StrategySettings } from "./strategy.ts";
import { candleSlot } from "./time.ts";
import { simulateHold } from "./trv2.ts";

const mins = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
export type B5 = { end: number; dir: number }[]; // the day's 5-min candles: minute they close, Supertrend side
export interface Exit { entry: string; exit: string; price: number; status: string }
/** Hold from the trigger until the stop, a 5-min Supertrend turn against the trade, or 15:15. Same fill and same-minute stop rules as simulateHold. */
export function holdTrend(side: Side, trigger: number, sl: number, oneMin: Candle[], b5: B5, fromSlot: string, toSlot: string): Exit | null {
  const up = side === "CE", d = up ? 1 : -1, day = oneMin.filter((c) => candleSlot(c.t) < "15:15");
  const i = day.findIndex((c) => { const s = candleSlot(c.t); return s >= fromSlot && s < toSlot && (up ? c.h >= trigger : c.l <= trigger); }); if (i < 0) return null;
  const entry = candleSlot(day[i].t), turn = new Set<number>(); let on = b5.filter((b) => b.end <= mins(entry)).pop()?.dir === d;
  for (const b of b5) if (b.end > mins(entry)) { if (b.dir === d) on = true; else if (on) { turn.add(b.end); break; } }
  for (const c of day.slice(i)) {
    const s = candleSlot(c.t);
    if (turn.has(mins(s))) return { entry, exit: s, price: c.o, status: "FLIP" };
    if (up ? c.l <= sl : c.h >= sl) return { entry, exit: s, price: sl, status: "SL" };
  }
  return { entry, exit: "15:15", price: day[day.length - 1].c, status: "TIME" };
}
/** The levels without anything to run into: planFor's room rule then always passes. */
export const noLevels = (lv: LevelsDoc): LevelsDoc => ({ ...lv, PDH: -1e9, R1: -1e9, R2: -1e9, PDL: 1e9, S1: 1e9, S2: 1e9, TC: NaN, BC: NaN });
export const TRN = [{ name: "C60", room: true, hold: false }, { name: "NR60", room: false, hold: false }, { name: "CH", room: true, hold: true }, { name: "NRH", room: false, hold: true }];
export interface TrnTrade extends Exit { side: Side; b_time: string; trigger: number; sl: number; target: number; R: number; pts: number }
export interface TrnDay { c15: Candle[]; idxs: number[]; e20: (number | null)[]; e50: (number | null)[]; atr: (number | null)[]; lv: LevelsDoc; s: StrategySettings; oneMin: Candle[]; b5: B5 }
/** One day's trades for one version. */
export function trnDay(d: TrnDay, v: { room: boolean; hold: boolean }): TrnTrade[] {
  const out: TrnTrade[] = []; let busy = "00:00";
  for (const i of d.idxs) {
    const slot = candleSlot(d.c15[i].t), close = mins(slot) + 15; if (close < 570 || close > 870 || out.length >= 2 || slot < busy) continue;
    const ev = evaluateSetup(d.c15.slice(Math.max(0, i - 5), i + 1), d.e20.slice(Math.max(0, i - 5), i + 1), d.e50.slice(Math.max(0, i - 5), i + 1), d.lv, d.s); if (ev.kind !== "setup") continue;
    const st = ev.setup, p = planFor("B", st.side, st.trigger, st.sl, st.b, d.atr[i], v.room ? d.lv : noLevels(d.lv), d.s); if (typeof p === "string") continue;
    const x = v.hold ? holdTrend(st.side, st.trigger, p.sl, d.oneMin, d.b5, st.bClose, st.validUntil) : simulateHold(st.side, st.trigger, p, d.oneMin, st.bClose, st.validUntil, { hold: 60, trail: false }); if (!x) continue;
    busy = x.exit; out.push({ ...x, side: st.side, b_time: slot, trigger: st.trigger, sl: p.sl, target: p.target, R: p.R, pts: (x.price - st.trigger) * (st.side === "CE" ? 1 : -1) });
  }
  return out;
}
