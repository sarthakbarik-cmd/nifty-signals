// Research only (owner 26 Dec 2026): the three ideas fixed in RESEARCH_QUEUE.md before testing. Pure helpers, no I/O, no orders.
import type { Candle } from "./candles.ts";
import type { Side } from "./strategy.ts";
import { simulateHold } from "./trv2.ts";
import { candleSlot } from "./time.ts";

const next = (s: string) => { const m = +s.slice(0, 2) * 60 + +s.slice(3, 5) + 1; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

/** Trend Rider 60, 2 lots: lot 1 booked at +1R; lot 2's stop then moves to the entry (from the next minute) and it runs to the
 *  2R target or the time exit. Before +1R both lots share the normal stop / time exit. Decided on Nifty 1-min candles. */
export function simulateSplit(side: Side, trigger: number, plan: { sl: number; target: number; R: number }, oneMin: Candle[], from: string, to: string, hold: number) {
  const up = side === "CE", dir = up ? 1 : -1;
  const a = simulateHold(side, trigger, { ...plan, target: trigger + dir * plan.R }, oneMin, from, to, { hold, trail: false });
  if (!a) return null;
  type X = { exit: string; price: number; status: string };
  const one: X = { exit: a.exit, price: a.price, status: a.status };
  if (a.status !== "TARGET") return { entry: a.entry, legs: [one, { ...one }] };
  const k0 = oneMin.find((c) => candleSlot(c.t) === a.exit)!;
  if (up ? k0.h >= plan.target : k0.l <= plan.target) return { entry: a.entry, legs: [one, { exit: a.exit, price: plan.target, status: "TARGET" }] };
  const lim = +a.entry.slice(0, 2) * 60 + +a.entry.slice(3, 5) + hold;
  const last = lim < 915 ? `${String(Math.floor(lim / 60)).padStart(2, "0")}:${String(lim % 60).padStart(2, "0")}` : "15:15";
  let two: X | null = null, end: Candle = k0;
  for (const c of oneMin) {
    const s = candleSlot(c.t);
    if (s < next(a.exit)) continue;
    if (s >= last) { two = { exit: last, price: c.o, status: "TIME" }; break; }
    end = c;
    if (up ? c.l <= trigger : c.h >= trigger) { two = { exit: s, price: trigger, status: "COST" }; break; }
    if (up ? c.h >= plan.target : c.l <= plan.target) { two = { exit: s, price: plan.target, status: "TARGET" }; break; }
  }
  return { entry: a.entry, legs: [one, two ?? { exit: "15:15", price: end.c, status: "TIME" }] };
}

/** Late-day momentum signal: sign of the first-15-min move when it is larger than `k` × the SD of the previous `n` mornings. */
export function lateSide(prevMoves: number[], today: number, k = 0.75, n = 60): Side | null {
  const p = prevMoves.slice(-n);
  if (p.length < n) return null;
  const m = p.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(p.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
  return Math.abs(today) > k * sd ? (today > 0 ? "CE" : "PE") : null;
}

export const sma = (v: number[], n: number) => (v.length < n ? null : v.slice(-n).reduce((a, b) => a + b, 0) / n);
/** Wilder RSI(2) of the last value. */
export function rsi2(v: number[]): number | null {
  const x = v.slice(-60); if (x.length < 10) return null;
  let g = 0, l = 0;
  for (let i = 1; i < x.length; i++) { const d = x[i] - x[i - 1], u = Math.max(d, 0), w = Math.max(-d, 0); if (i <= 2) { g += u / 2; l += w / 2; } else { g = (g + u) / 2; l = (l + w) / 2; } }
  return g + l === 0 ? 50 : 100 * g / (g + l);
}
/** Dip signal on a close series: above the 200-day average and RSI(2) < 10. */
export const dipBuy = (v: number[]) => { const m = sma(v, 200), r = rsi2(v); return m != null && r != null && v[v.length - 1] > m && r < 10; };
export const dipExit = (v: number[], held: number) => v[v.length - 1] > sma(v, 5)! || held >= 5;
