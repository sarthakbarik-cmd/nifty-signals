// Research only (owner 25 Dec 2026): monthly Nifty iron condor from the Dhan video, rules fixed in RESEARCH_QUEUE.md.
// Pure helpers: Black-Scholes delta (strike choice), and the day-by-day exit walk. No orders, ever.
import { legCharges } from "./practice.ts";

export const IC_R = 0.065; // risk-free rate for delta
const ncdf = (x: number) => { // Abramowitz–Stegun
  const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
};
export function bsPrice(S: number, K: number, T: number, v: number, type: "CE" | "PE", r = IC_R): number {
  const d1 = (Math.log(S / K) + (r + v * v / 2) * T) / (v * Math.sqrt(T)), d2 = d1 - v * Math.sqrt(T);
  return type === "CE" ? S * ncdf(d1) - K * Math.exp(-r * T) * ncdf(d2) : K * Math.exp(-r * T) * ncdf(-d2) - S * ncdf(-d1);
}
/** Absolute delta of an option from its market price (implied vol by bisection); null if the price is below intrinsic. */
export function deltaFromPrice(px: number, S: number, K: number, T: number, type: "CE" | "PE", r = IC_R): number | null {
  let lo = 0.01, hi = 3;
  if (px <= bsPrice(S, K, T, lo, type, r) || px >= bsPrice(S, K, T, hi, type, r)) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (bsPrice(S, K, T, m, type, r) > px) hi = m; else lo = m; }
  const v = (lo + hi) / 2, d1 = (Math.log(S / K) + (r + v * v / 2) * T) / (v * Math.sqrt(T));
  return type === "CE" ? ncdf(d1) : 1 - ncdf(d1);
}

export interface Cand { strike: number; px: number; delta: number; key: string }
/** Short leg nearest `shortD` delta; hedge nearest `longD` delta and further out than the short. */
export function pickWing(c: Cand[], type: "CE" | "PE", shortD = 0.30, longD = 0.16): { short: Cand; long: Cand } | null {
  if (!c.length) return null;
  const short = c.reduce((a, b) => (Math.abs(b.delta - shortD) < Math.abs(a.delta - shortD) ? b : a));
  const out = c.filter((x) => (type === "CE" ? x.strike > short.strike : x.strike < short.strike));
  if (!out.length) return null;
  const long = out.reduce((a, b) => (Math.abs(b.delta - longD) < Math.abs(a.delta - longD) ? b : a));
  return { short, long };
}

export interface Leg { key: string; strike: number; type: "CE" | "PE"; side: "S" | "B"; entry: number }
export interface DBar { d: string; o: number; h: number; l: number; c: number }
export interface IcOpts { mode: "LEG" | "NET"; stopMult: number; targetFrac: number; exitDay: string; slip: number }
export type IBar = { t: string; o: number; h: number; l: number; c: number };
export type Intraday = (day: string) => Promise<Map<string, IBar[]>>;

/** Net cost to close (shorts bought back − longs sold), with slippage. */
const closeCost = (legs: Leg[], px: (l: Leg) => number, slip: number) =>
  legs.reduce((a, l) => a + (l.side === "S" ? px(l) + slip : -Math.max(px(l) - slip, 0)), 0);

/** Walk the hold day by day (days after entry up to exitDay). LEG: a short leg trading ≥ stopMult × its entry closes the
 *  whole condor at that minute (intraday 1-min of the stop day). NET: loss ≥ credit at a close. Both: value ≤ (1−targetFrac)
 *  × credit at a close → profit exit; exitDay close → TIME. Missing bars carry the last close. ₹ per 1 lot of `lot`. */
export async function walkIC(legs: Leg[], days: Map<string, DBar[]>, entryDay: string, o: IcOpts, lot: number, intraday: Intraday) {
  const credit = legs.reduce((a, l) => a + (l.side === "S" ? l.entry : -l.entry), 0);
  const dates = [...new Set([...days.values()].flat().map((b) => b.d))].filter((d) => d > entryDay && d <= o.exitDay).sort();
  const last = new Map(legs.map((l) => [l.key, l.entry]));
  let exit: { day: string; reason: string; px: Map<string, number> } | null = null;
  for (const d of dates) {
    const bar = new Map(legs.map((l) => [l.key, days.get(l.key)?.find((b) => b.d === d)]));
    if (o.mode === "LEG") {
      const hit = legs.find((l) => l.side === "S" && (bar.get(l.key)?.h ?? 0) >= o.stopMult * l.entry);
      if (hit) {
        const stop = o.stopMult * hit.entry, m = await intraday(d).catch(() => new Map<string, IBar[]>());
        const hc = m.get(hit.key) ?? [], i = hc.findIndex((k) => k.h >= stop);
        const px = new Map<string, number>();
        if (i >= 0) {
          const t = hc[i].t;
          for (const l of legs) {
            if (l.key === hit.key) { px.set(l.key, Math.max(hc[i].o, stop)); continue; }
            const s = (m.get(l.key) ?? []).filter((k) => k.t <= t).pop();
            px.set(l.key, s?.c ?? bar.get(l.key)?.c ?? last.get(l.key)!);
          }
        } else for (const l of legs) px.set(l.key, l.key === hit.key ? Math.max(bar.get(l.key)!.o, stop) : bar.get(l.key)?.c ?? last.get(l.key)!);
        exit = { day: d, reason: "STOP", px }; break;
      }
    }
    for (const l of legs) { const b = bar.get(l.key); if (b) last.set(l.key, b.c); }
    const value = closeCost(legs, (l) => last.get(l.key)!, o.slip);
    if (value <= (1 - o.targetFrac) * credit) { exit = { day: d, reason: "TARGET", px: new Map(last) }; break; }
    if (o.mode === "NET" && value - credit >= credit) { exit = { day: d, reason: "STOP", px: new Map(last) }; break; }
    if (d === o.exitDay) { exit = { day: d, reason: "TIME", px: new Map(last) }; break; }
  }
  if (!exit) exit = { day: dates[dates.length - 1] ?? entryDay, reason: "TIME", px: new Map(last) };
  const value = closeCost(legs, (l) => exit!.px.get(l.key)!, o.slip);
  const charges = legs.reduce((a, l) => {
    const xp = l.side === "S" ? exit!.px.get(l.key)! + o.slip : Math.max(exit!.px.get(l.key)! - o.slip, 0);
    return a + legCharges(l.entry * lot, l.side === "S" ? "SELL" : "BUY").total + legCharges(xp * lot, l.side === "S" ? "BUY" : "SELL").total;
  }, 0);
  return { credit, exitValue: value, exitDay: exit.day, reason: exit.reason, charges: Math.round(charges), pnl: Math.round((credit - value) * lot - charges) };
}
