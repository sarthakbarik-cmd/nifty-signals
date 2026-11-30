// EMA-crossover research (1 Dec 2026, owner's idea) — research only, no orders, no live effect.
// Rules fixed BEFORE testing:
//  • Nifty 50 bars of `tf` minutes (session-aligned from 09:15), EMAs computed continuously across days.
//  • Fast EMA crosses ABOVE slow at a bar close → buy ATM CE; crosses BELOW → buy ATM PE (1 lot).
//  • Exit on the opposite cross (and take the new side at once = stop-and-reverse) or at 15:15.
//  • New entries only for crosses that close between 09:30 and 14:45. Flat every evening.
//  • Optional trend filter: CE only above EMA(trend), PE only below. Optional max trades per day.
//  • Fills: option 1-min OPEN of the minute after the signal bar closes; time exit = 1-min close at 15:14.
//    ATM = Nifty close of the signal bar rounded to 50; weekly expiry, rolled on expiry day and the day before.
import { aggregate, type Candle } from "./candles.ts";
import { candleDate, candleSlot } from "./time.ts";

export interface EmaCfg { name: string; tf: number; fast: number; slow: number; trend?: number; maxTrades?: number; carry?: boolean; sell?: boolean; hedge?: number }
export const EMA_VARIANTS: EmaCfg[] = [
  { name: "X1", tf: 5, fast: 9, slow: 21 },                 // classic 5-min 9/21
  { name: "X2", tf: 5, fast: 9, slow: 21, trend: 200 },     // + trade only with the 5-min EMA200 trend
  { name: "X3", tf: 15, fast: 9, slow: 21 },                // slower: 15-min 9/21
  { name: "X4", tf: 5, fast: 9, slow: 21, maxTrades: 3 },   // 5-min 9/21, max 3 trades a day
  // added 30 Nov 2026 (owner's chart: 15-min EMA 20/50), rules fixed before testing
  { name: "X5", tf: 15, fast: 20, slow: 50 },               // fresh 15-min 20/50 crossovers only
  { name: "X6", tf: 15, fast: 20, slow: 50, carry: true },  // + every day at 09:30 take the side the EMAs already point to
  // added 30 Nov 2026 — SELLING the same signals (bullish → sell ATM PE, bearish → sell ATM CE), rules fixed before testing
  { name: "S5", tf: 15, fast: 20, slow: 50, sell: true },
  { name: "S5H", tf: 15, fast: 20, slow: 50, sell: true, hedge: 200 },             // + buy 200 pts OTM (credit spread)
  { name: "S6", tf: 15, fast: 20, slow: 50, carry: true, sell: true },
  { name: "S6H", tf: 15, fast: 20, slow: 50, carry: true, sell: true, hedge: 200 },
];
const START = "09:30", LAST_ENTRY = "14:45", EXIT = "15:15";

export interface XTrade { variant: string; date: string; side: "CE" | "PE"; entry_min: string; exit_min: string; entry_spot: number; exit_spot: number; reason: "CROSS" | "TIME" }

const pad = (n: number) => String(n).padStart(2, "0");
const addMin = (hhmm: string, m: number) => { const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + m; return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };

export function emaLine(closes: number[], n: number): number[] {
  const k = 2 / (n + 1), out: number[] = [];
  let e = closes[0];
  for (const c of closes) { e = c * k + e * (1 - k); out.push(e); }
  return out;
}

/** Trades for the test days. `c1` = Nifty 1-min candles oldest first, including warm-up days before the first test day. */
export function emaTrades(c1: Candle[], testDays: Set<string>, cfg: EmaCfg): XTrade[] {
  const byDay = new Map<string, Candle[]>();
  for (const c of c1) { const d = candleDate(c.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(c); }
  const bars = [...byDay.keys()].sort().flatMap((d) => aggregate(byDay.get(d)!, cfg.tf));
  const closes = bars.map((b) => b.c);
  const f = emaLine(closes, cfg.fast), s = emaLine(closes, cfg.slow), tr = cfg.trend ? emaLine(closes, cfg.trend) : null;
  const out: XTrade[] = [];
  let pos: { side: "CE" | "PE"; date: string; entry_min: string; entry_spot: number } | null = null;
  let day = "", taken = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], d = candleDate(b.t);
    if (d !== day) { day = d; taken = 0; pos = null; }
    if (!testDays.has(d)) continue;
    const end = addMin(candleSlot(b.t), cfg.tf);
    const up = f[i - 1] <= s[i - 1] && f[i] > s[i], down = f[i - 1] >= s[i - 1] && f[i] < s[i];
    const close = (min: string, reason: XTrade["reason"]) => {
      if (!pos) return;
      out.push({ variant: cfg.name, date: d, side: pos.side, entry_min: pos.entry_min, exit_min: min, entry_spot: pos.entry_spot, exit_spot: b.c, reason });
      pos = null;
    };
    if (end >= EXIT) { close(EXIT, "TIME"); continue; }
    if (pos && ((pos.side === "CE" && down) || (pos.side === "PE" && up))) close(end, "CROSS");
    // carry: on the first bar ending at/after 09:30, with no trade yet today, take the side the EMAs point to
    const carryNow: boolean = Boolean(cfg.carry) && !pos && taken === 0 && end >= START && end <= LAST_ENTRY && !(up || down);
    if (((up || down) || carryNow) && !pos && end >= START && end <= LAST_ENTRY && taken < (cfg.maxTrades ?? 99)) {
      const side: "CE" | "PE" = (up || (carryNow && f[i] > s[i])) ? "CE" : "PE";
      const trendOk = !tr || (side === "CE" ? b.c > tr[i] : b.c < tr[i]);
      if (trendOk) { pos = { side, date: d, entry_min: end, entry_spot: b.c }; taken++; }
    }
  }
  return out;
}

/** Option price for a decision minute: OPEN of that minute's 1-min candle (or the last close before it). */
export function openAt(c: Candle[], day: string, hhmm: string): number | null {
  let prev: number | null = null;
  for (const k of c) {
    if (candleDate(k.t) !== day) continue;
    const m = candleSlot(k.t);
    if (m === hhmm) return k.o;
    if (m > hhmm) return prev ?? k.o;
    prev = k.c;
  }
  return prev;
}
// Result (real expired-option prices, Dec 2025 – Nov 2026, 1 lot, ₹125/trade):
//   X1 5m 9/21 +₹62,194 / 518 trades (31% win, max DD −₹42,670) · X2 +EMA200 +₹28,699 / 250 · X3 15m +₹26,323 / 187 (45% win, DD −₹47,886)
//   X4 max 3/day +₹35,651 / 440. With a −₹3,000 daily stop: X1 +₹52,187 (DD −₹27,854). At ₹200/trade costs X1 falls to about +₹19k.
//   Profit came from Feb–Jun 2026; Jul–Oct 2026 lost (choppy market). Not adopted yet — owner to decide.
// X5/X6 (15-min EMA 20/50, real option prices, Dec 2025 – Nov 2026): X5 −₹588 / 108 trades (42% win, DD −₹47,749; +₹7,584 with −₹3,000 daily stop)
//   X6 (carry) −₹88,330 / 348 trades (DD −₹1.37 lakh). Not adopted.
// Selling the same signals (real prices, Dec 2025 – Nov 2026, 1 lot): S5 naked +₹20,852 / 108 (55% win, DD −₹37,790, worst trade −₹9,004)
//   S5H (+200-pt hedge) −₹18,891 · S6 naked −₹24,922 (worst day −₹18,494) · S6H −₹90,789. Hedged selling (the only version that
//   fits ₹50k) loses; naked S5 needs ~₹1.2–1.6 lakh margin per lot. Not adopted.
