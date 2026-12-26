// Range breakout on paper beside Trend Rider (owner approved 26 Dec 2026). Pure: no I/O, no orders, no messages.
// Same rules as the backtest: setup B of brk.ts with the EMA/Supertrend filter, and the two-chart stop of twosl.ts (₹2,000 cap on the
// option's 1-min close, ₹3,000 emergency). One trade a day, 1 lot. Worked out after the close from the day's 1-min candles.
import { type Brk, brkAt, brkPlan, type Ind } from "./brk.ts";
import type { Candle } from "./candles.ts";
import { atmStrike, closeAt } from "./optbt.ts";
import { supertrend } from "./popbt.ts";
import { atrSeries, ema } from "./strategy.ts";
import { candleDate, candleSlot } from "./time.ts";
import { type PathMin, twoSl } from "./twosl.ts";

export const REVIEW_AFTER = 20; // trades, then the owner decides
const r2 = (x: number) => Math.round(x * 100) / 100;

/** 09:15–15:29 candles only, with EMA20 / EMA50, ATR14 and Supertrend(10,3). */
export function brkInd(c15: Candle[]): { b15: Candle[]; ind: Ind } {
  const b15 = c15.filter((c) => { const t = candleSlot(c.t); return t >= "09:15" && t < "15:30"; }), cl = b15.map((c) => c.c);
  // deno-lint-ignore no-explicit-any
  return { b15, ind: { e20: ema(cl, 20), e50: ema(cl, 50), atr: atrSeries(b15), dir: supertrend(b15 as any, 10, 3) } as any };
}

export interface BrkSignal { s: Brk; entry: number; sl: number; target: number; R: number; strike: number }
/** The day's first filtered range breakout. A string = why there is no trade. */
export function brkSignal(c15: Candle[], oneMin: Candle[], day: string): BrkSignal | string {
  const { b15, ind } = brkInd(c15);
  const s = b15.flatMap((c, i) => (candleDate(c.t) === day ? brkAt(b15, i, ind, []) : [])).find((x) => x.setup === "B" && x.filter);
  if (!s) return "no range breakout";
  const k = oneMin.find((x) => candleDate(x.t) === day && candleSlot(x.t) >= s.entrySlot), p = k && brkPlan(s.side, k.o, s.stop);
  return k && p ? { s, entry: k.o, ...p, strike: atmStrike(k.o) } : `${s.side} breakout ${s.b_time}: opened beyond its stop`;
}

export interface BreakoutRow {
  date: string; status: string; reason: string | null; side?: string; b_time?: string; entry_time?: string; exit_time?: string | null;
  strike?: number; expiry?: string; option_key?: string; nifty_entry?: number; nifty_sl?: number; nifty_target?: number; r?: number;
  entry_premium?: number; exit_premium?: number; pnl_rs?: number | null; details?: Record<string, unknown>;
}
/** The finished paper trade. `opt` = the option's 1-min candles of the day. */
export function brkResult(day: string, g: BrkSignal, opt: Candle[], oneMin: Candle[], expiry: string, key: string): BreakoutRow {
  const nif = new Map(oneMin.map((c) => [c.t.slice(0, 16), c])), from = g.s.entrySlot;
  const path = opt.filter((c) => { const m = candleSlot(c.t); return candleDate(c.t) === day && m >= from && m < "15:15"; })
    .flatMap((c): PathMin[] => { const n = nif.get(c.t.slice(0, 16)); return n ? [[candleSlot(c.t), n.h, n.l, n.c, c.h, c.l, c.c]] : []; });
  const oIn = closeAt(opt, day, from);
  const row: BreakoutRow = { date: day, status: "NO_PRICE", reason: "no option prices", side: g.s.side, b_time: g.s.b_time, entry_time: from, strike: g.strike, expiry, option_key: key,
    nifty_entry: g.entry, nifty_sl: r2(g.sl), nifty_target: r2(g.target), r: r2(g.R) };
  const t = oIn == null ? null : { entry: g.entry, sl: g.sl, target: g.target, R: g.R, opt: oIn }, x = t && twoSl(g.s.side, t, path, { cap: true, emg: true });
  if (!t || !x) return row;
  const base = twoSl(g.s.side, t, path, {})!; // the same trade with the Nifty stop only
  return { ...row, status: x.status, reason: null, exit_time: x.exit, entry_premium: r2(t.opt + 1), exit_premium: r2(x.out), pnl_rs: x.pnl,
    details: { gap: g.s.gap, stress: x.stress, nifty_stop_only: { status: base.status, exit: base.exit, pnl: base.pnl } } };
}
