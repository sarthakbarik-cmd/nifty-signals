// Research only (owner 26 Dec 2026): the stop watches Nifty AND the option. Rules fixed in RESEARCH_QUEUE.md before testing. Pure: no I/O, no orders.
// Replays a stored 1-min path [minute, Nifty h, l, c, option h, l, c] from the entry minute to 15:14.
import type { Side } from "./strategy.ts";
import { LOT } from "./optbt.ts";
import { legCharges } from "./practice.ts";

export type PathMin = [string, number, number, number, number, number, number];
export interface TwoOpts { cap?: boolean; emg?: boolean; cost?: boolean; skip?: boolean }
export const TWO = { cap: 2000, emg: 3000, maxR: 50, slip: 1 };
export const TWO_VARIANTS: { name: string; o: TwoOpts }[] = [
  { name: "N", o: {} }, { name: "CAP", o: { cap: true } }, { name: "CAPE", o: { cap: true, emg: true } }, { name: "COST", o: { cost: true } }, { name: "SKIP", o: { skip: true } },
  { name: "ALLNS", o: { cap: true, emg: true, cost: true } }, { name: "ALL", o: { cap: true, emg: true, cost: true, skip: true } },
];
/** Net rupees for 1 lot bought at `inP` and sold at `outP` (both after slippage), real charges. */
export const net = (inP: number, outP: number) => (outP - inP) * LOT - legCharges(inP * LOT, "BUY").total - legCharges(outP * LOT, "SELL").total;

export interface TwoExit { status: string; exit: string; pnl: number; stress: number; out: number }
/** `out` = the option's sell price after slippage. `stress` prices a Nifty-stop exit at the option's low of that minute instead of its close. null = trade skipped or no path. */
export function twoSl(side: Side, t: { entry: number; sl: number; target: number; R: number; opt: number }, path: PathMin[], o: TwoOpts): TwoExit | null {
  if (o.skip && t.R > TWO.maxR) return null;
  const up = side === "CE", dir = up ? 1 : -1, inP = t.opt + TWO.slip, sell = (x: number) => Math.max(0.05, x - TWO.slip);
  // option price at which the emergency order fills for a net loss of TWO.emg
  let e = inP; while (e > 0.05 && net(inP, sell(e)) > -TWO.emg) e -= 0.05;
  let sl = t.sl, best = t.entry, on = false, trailed = false;
  const done = (status: string, exit: string, price: number, low = price): TwoExit => ({ status, exit, pnl: Math.round(net(inP, sell(price))), stress: Math.round(net(inP, sell(low))), out: sell(price) });
  for (let i = 0; i < path.length; i++) {
    const [m, nh, nl, , oh, ol, oc] = path[i], live = i > 0, armed = on; // the option is bought at the entry minute's close
    const nifty = up ? nl <= sl : nh >= sl, emg = !!o.emg && live && ol <= e;
    if (nifty || emg) {
      const hit = Math.min(e, oh);
      return emg && (!nifty || hit < oc) ? done("EMERGENCY", m, hit) : done(trailed ? "TRAIL" : "SL", m, oc, live ? ol : oc);
    }
    if (up ? nh >= t.target : nl <= t.target) return done("TARGET", m, oc);
    if (o.cap && live && net(inP, sell(oc)) <= -TWO.cap) return done("CAP", m, oc);
    if (o.cost && live && armed && net(inP, sell(oc)) <= 0) return done("COST", m, oc);
    best = up ? Math.max(best, nh) : Math.min(best, nl);
    if ((best - t.entry) * dir >= t.R) { on = true; const n = best - dir * t.R; if (up ? n > sl : n < sl) { sl = n; trailed = true; } }
  }
  const l = path[path.length - 1];
  return l ? done("TIME", "15:15", l[6]) : null;
}
