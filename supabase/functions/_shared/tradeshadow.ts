// Shadow plans for the owner's REAL trades (owner 10 Dec 2026) — after-close comparison only: no orders, no alerts,
// no live effect. Each real trade is replayed per 1 lot from the owner's actual fill price on the option's 1-min candles:
//   A: stop −15 pts, target +30 · B: stop −15, target +20 · C: stop −20, no target (pts = ₹ of option premium)
//   Exit if neither hits: entries before 12:00 → the 12:00 price (11:59 close); entries from 12:00 → the day's close (15:14 close).
//   Starts on the minute AFTER the entry minute (the entry minute's high/low may be from before the fill).
//   A minute touching both stop and target counts as the stop. Stop/time exits −₹0.5 slippage; targets fill at the price.
//   Plans are in Nifty-size points, so they apply to NIFTY, FINNIFTY and MIDCPNIFTY options only.
import { legCharges } from "./practice.ts";

export interface ShadowPlan { name: "A" | "B" | "C"; stop: number; target: number | null }
export const SHADOW_PLANS: ShadowPlan[] = [{ name: "A", stop: 15, target: 30 }, { name: "B", stop: 15, target: 20 }, { name: "C", stop: 20, target: null }];
export interface Candle1 { t: string; o: number; h: number; l: number; c: number }
export interface PlanResult { exit: number; at: string; why: "STOP" | "TARGET" | "TIME"; pts: number; rs: number }

const r2 = (x: number) => Math.round(x * 100) / 100;
const hhmm = (t: string) => t.slice(11, 16);
/** Lot size by underlying (NSE/BSE, Dec 2026); null = not a plan instrument. */
export function lotFor(symbol: string): number | null {
  const s = symbol.toUpperCase().replace(/\s+/g, "");
  if (s.startsWith("MIDCPNIFTY")) return 120;
  if (s.startsWith("FINNIFTY")) return 60;
  if (s.startsWith("NIFTY")) return 65;
  return null;
}
/** Net ₹ for 1 lot bought at `entry` and sold at `exit`, after real charges. */
export const netRs = (entry: number, exit: number, lot: number) =>
  Math.round((exit - entry) * lot - legCharges(entry * lot, "BUY").total - legCharges(exit * lot, "SELL").total);
/** The time exit for an entry at `entryHHMM`. */
export const shadowCutoff = (entryHHMM: string) => (entryHHMM < "12:00" ? "11:59" : "15:14");

export function simulateShadow(candles: Candle1[], entry: number, entryHHMM: string, plan: ShadowPlan, lot: number, slip = 0.5): PlanResult | null {
  const cut = shadowCutoff(entryHHMM);
  const bars = candles.filter((k) => hhmm(k.t) > entryHHMM && hhmm(k.t) <= cut).sort((a, b) => a.t.localeCompare(b.t));
  if (!bars.length) return null;
  const sl = entry - plan.stop, tg = plan.target != null ? entry + plan.target : Infinity;
  for (const k of bars) {
    if (k.l <= sl) return done(Math.max(0.05, Math.min(k.o, sl) - slip), hhmm(k.t), "STOP");
    if (k.h >= tg) return done(tg, hhmm(k.t), "TARGET");
  }
  const last = bars[bars.length - 1];
  return done(Math.max(0.05, last.c - slip), hhmm(last.t), "TIME");
  function done(px: number, at: string, why: PlanResult["why"]): PlanResult {
    const exit = r2(px);
    return { exit, at, why, pts: r2(exit - entry), rs: netRs(entry, exit, lot) };
  }
}

export interface RealTrade { date: string; seq: number; symbol: string; instrument_token: string; qty: number; entry_at: string; exit_at: string | null;
  entry_price: number; exit_price: number | null; status: string }
/** One trade → its shadow row (per 1 lot). `candles` = that day's 1-min candles of the instrument. */
export function shadowRow(t: RealTrade, candles: Candle1[] | null) {
  const lot = lotFor(t.symbol), entryHHMM = String(t.entry_at).slice(11, 16);
  const base = { date: t.date, seq: t.seq, symbol: t.symbol, instrument_token: t.instrument_token, entry_time: entryHHMM, entry: t.entry_price,
    lots: lot ? Math.round((t.qty / lot) * 100) / 100 : null };
  if (!lot) return { ...base, status: "SKIPPED", reason: "plans are in Nifty points (not for this index)" };
  if (t.status !== "CLOSED" || t.exit_price == null) return { ...base, status: "SKIPPED", reason: "trade not closed the same day" };
  if (!candles?.length) return { ...base, status: "SKIPPED", reason: "no minute prices saved" };
  const plans: Record<string, PlanResult> = {};
  for (const p of SHADOW_PLANS) { const r = simulateShadow(candles, t.entry_price, entryHHMM, p, lot); if (r) plans[p.name] = r; }
  if (!Object.keys(plans).length) return { ...base, status: "SKIPPED", reason: "no prices after the entry" };
  return { ...base, status: "OK", reason: null, you: { exit: t.exit_price, at: String(t.exit_at ?? "").slice(11, 16), pts: r2(t.exit_price - t.entry_price),
    rs: netRs(t.entry_price, t.exit_price, lot) }, plans };
}
