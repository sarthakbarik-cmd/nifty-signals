// "Hold till 15:15" research (owner 10 Dec 2026) — research only, no orders, no alerts, no live effect.
// Rules fixed before testing:
//  • 09:20 bias (current rule) up → buy the ATM call, down → the ATM put; no bias → no trade. ATM from the 09:20 Nifty price.
//  • Expiry: current weekly, rolled to the next on expiry day and the trading day before (as in the other option tests).
//  • Entry at the OPEN of the 09:21 minute (+₹0.5 slippage). Exits at the stop price (or the minute's open if it gapped through)
//    −₹0.5 slippage; targets are limit fills at the target price; else the 15:14 close −₹0.5. Real Upstox charges per leg, lot 65.
//  • Same minute touches the stop and the target → the stop counts (conservative). A stop moved up this minute applies from the next.
//  Plan A: 1 lot, stop = sl% below entry, no target, exit 15:14.
//  Plan B: 2 lots, both with the sl% stop. At +tgt% sell 1 lot and move the other's stop to entry + ₹2 (covers charges);
//          then every further +tgt% (in rupees of premium) moves the stop up by the same step. Exit on the stop or 15:14.
//  Plan T: 1 lot with Plan B's trail but no partial booking.
import { legCharges } from "./practice.ts";

export const LOT = 65;
export type Bar = [string, number, number, number, number]; // [hh:mm, open, high, low, close]
//  Plan X (owner 10 Dec): 1 lot, NO stop, fixed target of `pts` rupees of premium; else exit 15:14. `mae` = deepest fall
//          below entry (₹ premium) before the exit — shows which stops would have been hit first.
//          `stopPts` (optional) = a fixed stop in ₹ of premium below entry; a minute touching both counts as the stop (`amb`).
export interface HoldCfg { plan: "A" | "B" | "T" | "X"; sl: number; tgt?: number; pts?: number; stopPts?: number; slip?: number; be?: number }
export interface Leg { exit: number; at: string; why: "SL" | "BE" | "TRAIL" | "TARGET" | "TIME" }
export interface HoldResult { entry: number; legs: Leg[]; pnl: number; mae: number; amb?: boolean }

const r2 = (x: number) => Math.round(x * 100) / 100;
const legPnl = (entry: number, exit: number) =>
  (exit - entry) * LOT - legCharges(entry * LOT, "BUY").total - legCharges(exit * LOT, "SELL").total;

/** `bars` = the option's 1-min bars from the entry minute (09:21) to 15:14, oldest first. */
export function simulateHold(bars: Bar[], cfg: HoldCfg): HoldResult | null {
  if (!bars.length) return null;
  const slip = cfg.slip ?? 0.5, be = cfg.be ?? 2;
  const E = r2(bars[0][1] + slip);
  const step = cfg.tgt ? E * cfg.tgt : 0;
  let stop = cfg.plan === "X" ? (cfg.stopPts ? E - cfg.stopPts : -Infinity) : E * (1 - cfg.sl), lots = cfg.plan === "B" ? 2 : 1, booked = false, moved = false;
  const legs: Leg[] = [];
  let low = E, amb = false;
  for (const [m, o, h, l] of bars) {
    low = Math.min(low, l); // a target minute's low counts as if it came first (conservative for "would a stop have hit")
    const tgtHit = cfg.plan === "X" && !!cfg.pts && h >= E + cfg.pts;
    if (tgtHit && l <= stop) amb = true;
    if (tgtHit && l > stop) {
      legs.push({ exit: r2(E + cfg.pts!), at: m, why: "TARGET" });
      lots = 0;
      break;
    }
    if (l <= stop) {
      const px = r2(Math.max(0.05, Math.min(o, stop) - slip));
      const why: Leg["why"] = !moved ? "SL" : stop <= E + be + 1e-9 ? "BE" : "TRAIL";
      for (let i = 0; i < lots; i++) legs.push({ exit: px, at: m, why });
      lots = 0;
      break;
    }
    if ((cfg.plan === "B" || cfg.plan === "T") && step > 0) {
      if (!booked && h >= E + step) {
        booked = true;
        if (cfg.plan === "B") { legs.push({ exit: r2(E + step), at: m, why: "TARGET" }); lots = 1; }
        stop = Math.max(stop, E + be); moved = true;
      }
      if (booked) {
        const k = Math.floor((h - E) / step) - 1; // at +2 steps the stop goes to +1 step, and so on
        if (k >= 1) stop = Math.max(stop, E + k * step);
      }
    }
  }
  if (lots > 0) {
    const last = bars[bars.length - 1];
    for (let i = 0; i < lots; i++) legs.push({ exit: r2(Math.max(0.05, last[4] - slip)), at: last[0], why: "TIME" });
  }
  return { entry: E, legs, pnl: Math.round(legs.reduce((a, g) => a + legPnl(E, g.exit), 0)), mae: r2(E - low), ...(amb ? { amb } : {}) };
}

export interface Summary {
  name: string; days: number; won: number; win_pct: number; total: number; avg: number; best: number; worst: number;
  max_loss_streak: number; max_drawdown: number; h1: number; h2: number; exits: Record<string, number>; avg_entry: number;
}
export function summarise(name: string, rows: { date: string; r: HoldResult }[], split: string): Summary {
  let run = 0, peak = 0, dd = 0, streak = 0, worstStreak = 0;
  const exits: Record<string, number> = {};
  for (const { r } of rows) {
    run += r.pnl; peak = Math.max(peak, run); dd = Math.max(dd, peak - run);
    streak = r.pnl < 0 ? streak + 1 : 0; worstStreak = Math.max(worstStreak, streak);
    for (const g of r.legs) exits[g.why] = (exits[g.why] ?? 0) + 1;
  }
  const n = rows.length, won = rows.filter((x) => x.r.pnl > 0).length, total = rows.reduce((a, x) => a + x.r.pnl, 0);
  return {
    name, days: n, won, win_pct: n ? Math.round((won / n) * 100) : 0, total, avg: n ? Math.round(total / n) : 0,
    best: Math.max(0, ...rows.map((x) => x.r.pnl)), worst: Math.min(0, ...rows.map((x) => x.r.pnl)),
    max_loss_streak: worstStreak, max_drawdown: Math.round(dd),
    h1: rows.filter((x) => x.date < split).reduce((a, x) => a + x.r.pnl, 0), h2: rows.filter((x) => x.date >= split).reduce((a, x) => a + x.r.pnl, 0),
    exits, avg_entry: n ? Math.round(rows.reduce((a, x) => a + x.r.entry, 0) / n) : 0,
  };
}
