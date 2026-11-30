// "Trend-aligned bracket" option-buying research (1 Dec 2026). Research only — no orders, no live effect.
// Rules fixed BEFORE testing. Choose on Dec 2025 – May 2026 (in-sample), confirm on Jun – Nov 2026 (out-of-sample), unchanged.
//
// Trend filter (all entries): CE only when the last closed 15-min EMA20 > EMA50 AND the 5-min close is above today's CPR top;
//   PE only when 15-min EMA20 < EMA50 AND the 5-min close is below the CPR bottom. (CPR from the previous session's H/L/C.)
// Entries (5-min Nifty bars, signal at bar close, window 09:45–14:30, one position at a time, max 2 trades/day):
//   E1 cross    — 5-min EMA9 crosses EMA21 in the trend direction.
//   E2 pullback — trend direction, EMA9 beyond EMA21, one of the previous 3 bars touched EMA21, this bar closes beyond EMA9 with a
//                 body in the trend direction (green for CE / red for PE).
//   E3 breakout — after 10:15, first 5-min close beyond the 09:15–10:15 high (CE) / low (PE) that day.
// Exits on the option's own 1-min prices (bracket): B1 +20% / −20%, B2 +30% / −20%, B3 +15% / −15%; same minute → stop first;
//   otherwise 15:15. Daily stop: no new trade once the day's closed P&L ≤ −₹3,000.
// Option: ATM of the signal-bar close, weekly expiry (rolled on expiry day and the day before), 1 lot, filled at the open of the
//   minute after the signal; costs ₹125 + 1 point slippage per trade.
import { aggregate, type Candle } from "./candles.ts";
import { candleDate, candleSlot } from "./time.ts";
import { emaLine } from "./emax.ts";

export type Entry = "E1" | "E2" | "E3";
export interface Bracket { name: string; tp: number; sl: number }
export const ENTRIES: Entry[] = ["E1", "E2", "E3"];
export const BRACKETS: Bracket[] = [{ name: "B1", tp: 0.20, sl: 0.20 }, { name: "B2", tp: 0.30, sl: 0.20 }, { name: "B3", tp: 0.15, sl: 0.15 }];
export const WINDOW = { start: "09:45", end: "14:30", orbEnd: "10:15", exit: "15:15" };

export interface Signal { entry: Entry; date: string; side: "CE" | "PE"; min: string; spot: number }

const pad = (n: number) => String(n).padStart(2, "0");
const addMin = (hhmm: string, m: number) => { const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + m; return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };

/** All candidate entry signals for the test days (positions/limits are applied later, per bracket). */
export function signals(c1: Candle[], testDays: Set<string>): Signal[] {
  const byDay = new Map<string, Candle[]>();
  for (const c of c1) { const d = candleDate(c.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(c); }
  const days = [...byDay.keys()].sort();
  const b5 = days.flatMap((d) => aggregate(byDay.get(d)!, 5)), b15 = days.flatMap((d) => aggregate(byDay.get(d)!, 15));
  const c5 = b5.map((b) => b.c), e9 = emaLine(c5, 9), e21 = emaLine(c5, 21);
  const c15 = b15.map((b) => b.c), e20 = emaLine(c15, 20), e50 = emaLine(c15, 50);
  const end15 = b15.map((b) => `${candleDate(b.t)} ${addMin(candleSlot(b.t), 15)}`);
  // per-day facts computed once: previous session's CPR and the first-hour range
  const cpr = new Map<string, { top: number; bot: number }>(), fhr = new Map<string, { hi: number; lo: number }>();
  for (let di = 0; di < days.length; di++) {
    const today = byDay.get(days[di])!, fh = today.filter((x) => candleSlot(x.t) < WINDOW.orbEnd);
    if (fh.length) fhr.set(days[di], { hi: Math.max(...fh.map((x) => x.h)), lo: Math.min(...fh.map((x) => x.l)) });
    if (di < 1) continue;
    const prev = byDay.get(days[di - 1])!;
    let H = -Infinity, L = Infinity;
    for (const x of prev) { if (x.h > H) H = x.h; if (x.l < L) L = x.l; }
    const C = prev[prev.length - 1].c, P = (H + L + C) / 3, BC = (H + L) / 2, TC = 2 * P - BC;
    cpr.set(days[di], { top: Math.max(TC, BC), bot: Math.min(TC, BC) });
  }
  const out: Signal[] = [];
  let j = -1, day = "", brokeUp = false, brokeDn = false;
  for (let i = 3; i < b5.length; i++) {
    const b = b5[i], d = candleDate(b.t), end = addMin(candleSlot(b.t), 5), key = `${d} ${end}`;
    while (j + 1 < b15.length && end15[j + 1] <= key) j++;
    if (d !== day) { day = d; brokeUp = false; brokeDn = false; }
    // first-hour breakout bookkeeping runs on every bar after 10:15 (even outside the trend filter)
    const r = fhr.get(d);
    const isBreakUp = !!r && end > WINDOW.orbEnd && b.c > r.hi && !brokeUp, isBreakDn = !!r && end > WINDOW.orbEnd && b.c < r.lo && !brokeDn;
    if (r && end > WINDOW.orbEnd) { if (b.c > r.hi) brokeUp = true; if (b.c < r.lo) brokeDn = true; }
    const lv = cpr.get(d);
    if (!testDays.has(d) || j < 0 || !lv || end < WINDOW.start || end > WINDOW.end) continue;
    const up = e20[j] > e50[j] && b.c > lv.top, dn = e20[j] < e50[j] && b.c < lv.bot;
    if (!up && !dn) continue;
    const side: "CE" | "PE" = up ? "CE" : "PE";
    const sg = up ? 1 : -1;
    // E1: cross in trend direction
    if (sg * (e9[i] - e21[i]) > 0 && sg * (e9[i - 1] - e21[i - 1]) <= 0) out.push({ entry: "E1", date: d, side, min: end, spot: b.c });
    // E2: pullback to EMA21, resume
    const touched = [1, 2, 3].some((k) => candleDate(b5[i - k].t) === d && (up ? b5[i - k].l <= e21[i - k] : b5[i - k].h >= e21[i - k]));
    if (sg * (e9[i] - e21[i]) > 0 && touched && sg * (b.c - e9[i]) > 0 && sg * (b.c - b.o) > 0) out.push({ entry: "E2", date: d, side, min: end, spot: b.c });
    // E3: first close beyond the first-hour range
    if (up ? isBreakUp : isBreakDn) out.push({ entry: "E3", date: d, side, min: end, spot: b.c });
  }
  return out;
}

export interface Fill { exitMin: string; exit: number; reason: "TARGET" | "SL" | "TIME" }
/** Bracket on the option's 1-min candles from the entry minute (entry = open of that minute). */
export function bracketExit(c: Candle[], day: string, entryMin: string, entry: number, br: Bracket): Fill | null {
  const tp = entry * (1 + br.tp), sl = entry * (1 - br.sl);
  let last: Candle | null = null;
  for (const k of c) {
    if (candleDate(k.t) !== day) continue;
    const m = candleSlot(k.t);
    if (m < entryMin) continue;
    if (m >= WINDOW.exit) break;
    last = k;
    if (k.l <= sl) return { exitMin: m, exit: Math.round(Math.min(sl, k.o) * 100) / 100, reason: "SL" }; // gap through the stop fills at the open
    if (k.h >= tp) return { exitMin: m, exit: Math.round(tp * 100) / 100, reason: "TARGET" };
  }
  return last ? { exitMin: WINDOW.exit, exit: last.c, reason: "TIME" } : null;
}

// Result (real expired-option prices, ₹125 + 1 pt slippage/trade, 1 lot):
//   In-sample (Dec 2025 – May 2026) best: E1_B2 (trend-filtered 5-min EMA9/21 cross, +30% / −20% bracket) +₹13,340 / 52 trades, 48% win.
//   Out-of-sample (Jun – Nov 2026), unchanged: E1_B2 −₹486 / 55 trades, 38% win → edge did NOT hold. No combination reached
//   ≥50% wins AND a profit in both halves (E3_B3 hit 54% out-of-sample but still lost money). Not adopted.
