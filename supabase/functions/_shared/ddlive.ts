// DD Nifty 4-indicator setup on paper beside Trend Rider and the range breakout (owner approved 26 Dec 2026). Pure: no orders, no messages.
// Original rules as backtested (dd.ts, step 4): 5-min Supertrend + RSI + R1/S1 + Bollinger, strike with a premium near 1% of Nifty, out only when the
// Supertrend turns or at 15:15. No ₹2,000 option stop (owner). First trade of the day, 1 lot. Worked out after the close from 1-min candles.
import type { BreakoutRow } from "./brklive.ts";
import type { Candle } from "./candles.ts";
import { bars5m, ddDay, ddInd, type DdTrade, hm, strikeNear } from "./dd.ts";
import { atmStrike, closeAt } from "./optbt.ts";
import type { Side } from "./strategy.ts";
import { candleDate, candleSlot } from "./time.ts";
import { net, TWO } from "./twosl.ts";

const r2 = (x: number) => Math.round(x * 100) / 100;
/** The day's first trade, or null. `c1` = 1-min Nifty candles with about four weeks of warm-up before `day`. */
export function ddSignal(c1: Candle[], day: string, lv: { R1: number; S1: number }): DdTrade | null {
  const b = bars5m(c1), idx = b.flatMap((c, i) => (candleDate(c.t) === day ? [i] : []));
  return ddDay(b, idx, ddInd(b), lv, c1.filter((c) => candleDate(c.t) === day), 4)[0] ?? null;
}
/** The finished paper trade. `load` gives a strike's 1-min option candles of the day (empty when there are none). */
export async function ddResult(day: string, t: DdTrade, expiry: string, load: (strike: number, side: Side) => Promise<{ key: string; candles: Candle[] }>): Promise<BreakoutRow> {
  const m = +t.entry_time.slice(0, 2) * 60 + +t.entry_time.slice(3, 5) - 1, today = (c: Candle[]) => c.filter((x) => candleDate(x.t) === day && candleSlot(x.t) >= "09:15");
  const row: BreakoutRow = { date: day, status: "NO_PRICE", reason: "no option prices", side: t.side, b_time: t.b_time, entry_time: t.entry_time, expiry, nifty_entry: t.entry, nifty_sl: r2(t.line), r: r2(t.dist) };
  const strike = await strikeNear(atmStrike(t.entry), t.side, t.entry / 100, async (k) => closeAt(today((await load(k, t.side)).candles), day, hm(m)));
  if (strike == null) return row;
  const o = await load(strike, t.side), c = today(o.candles), oIn = closeAt(c, day, t.entry_time), oOut = closeAt(c, day, t.exit_time >= "15:15" ? "15:14" : t.exit_time);
  if (oIn == null || oOut == null) return { ...row, strike, option_key: o.key };
  const inP = oIn + TWO.slip, out = Math.max(0.05, oOut - TWO.slip);
  return { ...row, status: t.status, reason: null, strike, option_key: o.key, exit_time: t.exit_time, entry_premium: r2(inP), exit_premium: r2(out), pnl_rs: Math.round(net(inP, out)), details: { nifty_exit: t.exit, pts: r2(t.pts) } };
}
