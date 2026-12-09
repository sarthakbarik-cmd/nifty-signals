// Signal Desk (step 3, owner 1 Dec 2026): Nifty 15-minute setups → Telegram alerts + automatic paper tracking. Pure.
// Rules approved by the owner before any test:
//  Common — 15-min candles, checked at each close from 09:45 to 14:45.
//   Bias: UP = EMA20 > EMA50 (15-min, continuous across days) AND close above CPR top; DOWN = mirror; else no signal.
//   Longs only with UP bias, shorts only with DOWN. No-trade zone: close inside the CPR band or within 20 pts of the pivot.
//   Key levels: R1 R2 S1 S2 P, CPR top/bottom, PDH PDL PDC (+ max call/put OI strikes when known, live only).
//   Each setup fires once per direction per day; at most 5 alerts a day (first come, first sent).
//  1 ORB — opening range = the 09:15 candle; long = first close above its high (short: below its low), with bias;
//          skipped when the range is < 40 or > 150 pts. Invalid back past the range midpoint.
//  2 PDH/PDL — breakout: first close above PDH (long) / below PDL (short), with bias;
//          rejection: candle trades below PDL but closes back above it, green (long) / mirror at PDH (short), with bias.
//  3 Candle at a key level — hammer / shooting star, engulfing, morning / evening star, piercing / dark cloud, tweezer;
//          low (bullish) or high (bearish) within 15 pts of a key level (or through it, closing back on the right side);
//          the 3 candles before moved against the signal; with bias; outside the no-trade zone.
//  Paper tracking (index): from the signal candle's close, +30 pts before −20 pts (same minute → stop first), else 15:15.
import { type Candle } from "./candles.ts";
import { computeLevels, type Levels } from "./levels.ts";
import { candleDate, candleSlot } from "./time.ts";

export type Dir = "LONG" | "SHORT";
export type Setup = "ORB" | "PDHL" | "CANDLE";
export interface Signal { setup: Setup; kind: string; dir: Dir; date: string; time: string; close: number; level: string; level_price: number; invalid: number }
export const SIG = { start: "09:45", end: "14:45", ntBand: 20, orbMin: 40, orbMax: 150, near: 15, target: 30, stop: 20, exit: "15:15", maxPerDay: 5 };

const pad = (n: number) => String(n).padStart(2, "0");
const addMin = (hhmm: string, m: number) => { const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + m; return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };
export function emaLine(closes: number[], n: number): number[] {
  const k = 2 / (n + 1), out: number[] = [];
  let e = closes[0];
  for (const c of closes) { e = c * k + e * (1 - k); out.push(e); }
  return out;
}

export function biasOf(close: number, e20: number, e50: number, lv: Levels): "UP" | "DOWN" | null {
  if (e20 > e50 && close > lv.TC) return "UP";
  if (e20 < e50 && close < lv.BC) return "DOWN";
  return null;
}
export const inNoTrade = (close: number, lv: Levels, band = SIG.ntBand) => (close >= lv.BC && close <= lv.TC) || Math.abs(close - lv.P) <= band;
export function keyLevels(lv: Levels, extra: { name: string; price: number }[] = []) {
  return [{ name: "R2", price: lv.R2 }, { name: "R1", price: lv.R1 }, { name: "Pivot", price: lv.P }, { name: "CPR top", price: lv.TC },
    { name: "CPR bottom", price: lv.BC }, { name: "S1", price: lv.S1 }, { name: "S2", price: lv.S2 }, { name: "PDH", price: lv.PDH },
    { name: "PDL", price: lv.PDL }, { name: "PDC", price: lv.PDC }, ...extra];
}

// ---------------------------------------------------------------- candlestick patterns on bar i (uses i-1, i-2)
const body = (b: Candle) => Math.abs(b.c - b.o), range = (b: Candle) => b.h - b.l;
const upper = (b: Candle) => b.h - Math.max(b.o, b.c), lower = (b: Candle) => Math.min(b.o, b.c) - b.l;
const green = (b: Candle) => b.c > b.o, red = (b: Candle) => b.c < b.o;
export function patternsAt(bars: Candle[], i: number): { name: string; dir: Dir }[] {
  const b = bars[i], p = bars[i - 1], q = bars[i - 2], out: { name: string; dir: Dir }[] = [];
  if (!b || range(b) < 10) return out;
  if (lower(b) >= 2 * body(b) && upper(b) <= body(b) / 3) out.push({ name: "Hammer", dir: "LONG" });
  if (upper(b) >= 2 * body(b) && lower(b) <= body(b) / 3) out.push({ name: "Shooting star", dir: "SHORT" });
  if (p) {
    if (red(p) && green(b) && b.o <= p.c && b.c >= p.o) out.push({ name: "Bullish engulfing", dir: "LONG" });
    if (green(p) && red(b) && b.o >= p.c && b.c <= p.o) out.push({ name: "Bearish engulfing", dir: "SHORT" });
    if (red(p) && green(b) && b.o < p.l && b.c > (p.o + p.c) / 2 && b.c < p.o) out.push({ name: "Piercing line", dir: "LONG" });
    if (green(p) && red(b) && b.o > p.h && b.c < (p.o + p.c) / 2 && b.c > p.o) out.push({ name: "Dark cloud cover", dir: "SHORT" });
    if (Math.abs(b.l - p.l) <= 5 && green(b)) out.push({ name: "Tweezer bottom", dir: "LONG" });
    if (Math.abs(b.h - p.h) <= 5 && red(b)) out.push({ name: "Tweezer top", dir: "SHORT" });
  }
  if (p && q) {
    if (red(q) && body(p) <= body(q) / 2 && green(b) && b.c > (q.o + q.c) / 2) out.push({ name: "Morning star", dir: "LONG" });
    if (green(q) && body(p) <= body(q) / 2 && red(b) && b.c < (q.o + q.c) / 2) out.push({ name: "Evening star", dir: "SHORT" });
  }
  return out;
}

// ---------------------------------------------------------------- scan
/** All signals on the test days. `c1` = Nifty 1-min candles oldest first, with warm-up days before the first test day. */
export function scanSignals(c1: Candle[], testDays: Set<string>, extraLevels: (date: string) => { name: string; price: number }[] = () => []): Signal[] {
  const byDay = new Map<string, Candle[]>();
  for (const c of c1) { const d = candleDate(c.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(c); }
  const days = [...byDay.keys()].sort();
  const bars: Candle[] = [];
  for (const d of days) {
    const g = byDay.get(d)!;
    // 15-min bars from 1-min (session-aligned)
    const m = new Map<string, Candle[]>();
    for (const c of g) { const s = candleSlot(c.t), mins = Number(s.slice(0, 2)) * 60 + Number(s.slice(3)); const st = 555 + Math.floor((mins - 555) / 15) * 15;
      const k = `${pad(Math.floor(st / 60))}:${pad(st % 60)}`; if (!m.has(k)) m.set(k, []); m.get(k)!.push(c); }
    for (const k of [...m.keys()].sort()) { const x = m.get(k)!; bars.push({ t: `${d}T${k}:00+05:30`, o: x[0].o, h: Math.max(...x.map((y) => y.h)), l: Math.min(...x.map((y) => y.l)), c: x[x.length - 1].c }); }
  }
  const closes = bars.map((b) => b.c), e20 = emaLine(closes, 20), e50 = emaLine(closes, 50);
  const lvBy = new Map<string, Levels>();
  for (let i = 1; i < days.length; i++) {
    const prev = byDay.get(days[i - 1])!;
    lvBy.set(days[i], computeLevels({ h: Math.max(...prev.map((x) => x.h)), l: Math.min(...prev.map((x) => x.l)), c: prev[prev.length - 1].c }, SIG.ntBand));
  }
  const out: Signal[] = [];
  let day = "", fired = new Set<string>(), orb: Candle | null = null;
  for (let i = 4; i < bars.length; i++) {
    const b = bars[i], d = candleDate(b.t), slot = candleSlot(b.t), close = addMin(slot, 15);
    if (d !== day) { day = d; fired = new Set(); orb = null; }
    if (slot === "09:15") orb = b;
    const lv = lvBy.get(d);
    if (!testDays.has(d) || !lv || close < SIG.start || close > SIG.end) continue;
    const bias = biasOf(b.c, e20[i], e50[i], lv);
    if (!bias || inNoTrade(b.c, lv)) continue;
    const dir: Dir = bias === "UP" ? "LONG" : "SHORT", pc = bars[i - 1].c;
    const push = (s: Omit<Signal, "date" | "time" | "close" | "dir">) => {
      const key = `${s.setup}:${dir}`;
      if (fired.has(key)) return;
      fired.add(key); out.push({ ...s, dir, date: d, time: close, close: b.c });
    };
    // 1 ORB
    if (orb && candleDate(orb.t) === d) {
      const w = orb.h - orb.l, mid = (orb.h + orb.l) / 2;
      if (w >= SIG.orbMin && w <= SIG.orbMax) {
        if (dir === "LONG" && b.c > orb.h && pc <= orb.h) push({ setup: "ORB", kind: "ORB breakout", level: "OR high", level_price: orb.h, invalid: mid });
        if (dir === "SHORT" && b.c < orb.l && pc >= orb.l) push({ setup: "ORB", kind: "ORB breakdown", level: "OR low", level_price: orb.l, invalid: mid });
      }
    }
    // 2 PDH / PDL
    if (dir === "LONG") {
      if (b.c > lv.PDH && pc <= lv.PDH) push({ setup: "PDHL", kind: "PDH breakout", level: "PDH", level_price: lv.PDH, invalid: lv.PDH - 20 });
      else if (b.l < lv.PDL && b.c > lv.PDL && green(b)) push({ setup: "PDHL", kind: "PDL rejection", level: "PDL", level_price: lv.PDL, invalid: b.l });
    } else {
      if (b.c < lv.PDL && pc >= lv.PDL) push({ setup: "PDHL", kind: "PDL breakdown", level: "PDL", level_price: lv.PDL, invalid: lv.PDL + 20 });
      else if (b.h > lv.PDH && b.c < lv.PDH && red(b)) push({ setup: "PDHL", kind: "PDH rejection", level: "PDH", level_price: lv.PDH, invalid: b.h });
    }
    // 3 candle pattern at a key level, after a move against the signal
    const moveAgainst = dir === "LONG" ? bars[i - 1].c < bars[i - 4].c : bars[i - 1].c > bars[i - 4].c;
    if (moveAgainst) {
      for (const p of patternsAt(bars, i).filter((x) => x.dir === dir)) {
        const lows = Math.min(b.l, bars[i - 1].l, bars[i - 2].l), highs = Math.max(b.h, bars[i - 1].h, bars[i - 2].h);
        const ext = dir === "LONG" ? (p.name === "Morning star" ? lows : b.l) : (p.name === "Evening star" ? highs : b.h);
        const lvl = keyLevels(lv, extraLevels(d)).find((k) => dir === "LONG" ? ext <= k.price + SIG.near && b.c >= k.price : ext >= k.price - SIG.near && b.c <= k.price);
        if (lvl) { push({ setup: "CANDLE", kind: p.name, level: lvl.name, level_price: lvl.price, invalid: ext }); break; }
      }
    }
  }
  return out;
}

/** Morning bias as in the 09:20 message: 09:20 price above CPR → UP, below → DOWN; inside CPR or within 20 pts of PDC → null. */
export function morningBias(c1Day: Candle[], lv: Levels, band = 20): { bias: "UP" | "DOWN" | null; price: number | null } {
  const k = c1Day.find((x) => candleSlot(x.t) >= "09:20");
  if (!k) return { bias: null, price: null };
  const p = k.o;
  if ((p >= lv.BC && p <= lv.TC) || Math.abs(p - lv.PDC) <= band) return { bias: null, price: p };
  return { bias: p > lv.TC ? "UP" : "DOWN", price: p };
}

/** Index outcome on 1-min candles after the signal candle's close: +target before −stop (same minute → stop), else at 15:15. */
export function trackIndex(c1Day: Candle[], s: Signal): { status: "HIT" | "MISS" | "TIME"; pts: number; exit_time: string } {
  const sg = s.dir === "LONG" ? 1 : -1, tp = s.close + sg * SIG.target, sl = s.close - sg * SIG.stop;
  let last: Candle | null = null;
  for (const k of c1Day) {
    const m = candleSlot(k.t);
    if (m < s.time) continue;
    if (m >= SIG.exit) break;
    last = k;
    if (sg > 0 ? k.l <= sl : k.h >= sl) return { status: "MISS", pts: -SIG.stop, exit_time: m };
    if (sg > 0 ? k.h >= tp : k.l <= tp) return { status: "HIT", pts: SIG.target, exit_time: m };
  }
  return { status: "TIME", pts: last ? Math.round(sg * (last.c - s.close) * 100) / 100 : 0, exit_time: SIG.exit };
}

// ---------------------------------------------------------------- live alerts (owner approved after the backtest, 1 Dec 2026)
/** Live filters: PDH/PDL + candle only (ORB dropped), signal candle closing 10:00–13:45, WITH the 09:20 morning bias. */
export const LIVE = { setups: ["PDHL", "CANDLE"] as Setup[], from: "10:00", to: "13:59" };
export function liveFilter(sigs: Signal[], morning: "UP" | "DOWN" | null): Signal[] {
  return sigs.filter((s) => LIVE.setups.includes(s.setup) && s.time >= LIVE.from && s.time <= LIVE.to && morning != null &&
    (morning === "UP") === (s.dir === "LONG"));
}
/** Why a setup did NOT become a live alert (null = it passes the live filter). Mirrors liveFilter (owner 6 Dec 2026: daily "why no signal"). */
export function blockedWhy(s: Signal, morning: "UP" | "DOWN" | null): string | null {
  if (!LIVE.setups.includes(s.setup)) return `${s.setup} not live`;
  if (s.time < LIVE.from || s.time > LIVE.to) return "outside 10:00–14:00";
  if (morning == null) return "no 09:20 bias";
  if ((morning === "UP") !== (s.dir === "LONG")) return `against 09:20 bias ${morning === "UP" ? "↑" : "↓"}`;
  return null;
}
export interface Blocked { time: string; kind: string; dir: Dir; why: string }
export interface SigDayNote { date: string; morning: "UP" | "DOWN" | null; blocked: Blocked[] }
/** End-of-day note: the 09:20 bias and every setup the live filter blocked. */
export function dayNote(date: string, sigs: Signal[], morning: "UP" | "DOWN" | null): SigDayNote {
  const blocked: Blocked[] = [];
  for (const s of sigs.filter((x) => x.date === date)) { const why = blockedWhy(s, morning); if (why) blocked.push({ time: s.time, kind: s.kind, dir: s.dir, why }); }
  return { date, morning, blocked };
}
/** Backtest record shown until the live record has 10+ closed alerts (with 09:20 bias, Dec 2025 – Nov 2026). */
export const BACKTEST_RECORD: Record<Setup, string> = { PDHL: "backtest 50% of 72", CANDLE: "backtest 45% of 98", ORB: "dropped" };
const F = (x: number) => Math.round(x).toLocaleString("en-IN");
export function alertText(s: Signal, o: { strike?: number | null; type?: string | null; ltp?: number | null; practice?: boolean; record?: string }): string {
  // Layout 9 Dec 2026: everything that matters on the first line (the phone's notification preview shows only that).
  const up = s.dir === "LONG", arrow = up ? "↑" : "↓";
  const opt = o.strike ? ` · ${F(o.strike)} ${o.type}${o.ltp ? ` ≈ ₹${o.ltp}` : ""}` : "";
  const head = `${up ? "🟢" : "🔴"} NIFTY ${arrow} ${s.kind.toUpperCase()}${opt} · ${s.time}${o.practice ? " · PRACTICE" : ""}`;
  const why = s.setup === "PDHL"
    ? `Close ${F(s.close)} ${up ? "above" : "below"} ${s.level} ${F(s.level_price)}`
    : `${s.kind} at ${s.level} ${F(s.level_price)} · close ${F(s.close)}`;
  return [head, `${why} · with trend + 09:20 bias`, `Invalid ${up ? "below" : "above"} ${F(s.invalid)} · track +30 / −20 pts`,
    `Record: ${o.record ?? BACKTEST_RECORD[s.setup]}`, o.practice ? "🔒 Real account locked — practice only" : ""].filter(Boolean).join("\n");
}
/** ATM option result for a tracked alert: bought at the open of the signal minute, sold at the close of the exit minute (or 15:14). */
export function trackOption(optC1: Candle[], s: Signal, exitTime: string): { entry: number; exit: number } | null {
  let entry: number | null = null, exit: number | null = null;
  const last = exitTime >= SIG.exit ? "15:14" : exitTime;
  for (const k of optC1) {
    const m = candleSlot(k.t);
    if (entry == null && m >= s.time) entry = k.o;
    if (m <= last) exit = k.c; else break;
  }
  return entry != null && exit != null ? { entry, exit } : null;
}

/** Apply the 5-a-day cap (first come, first sent) — signals sorted by time. */
export function capPerDay(sigs: Signal[], n = SIG.maxPerDay): Signal[] {
  const count = new Map<string, number>();
  return [...sigs].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).filter((s) => {
    const c = count.get(s.date) ?? 0; if (c >= n) return false; count.set(s.date, c + 1); return true;
  });
}

// Backtest (sigbt, Nifty 1-min, Dec 2025 – Nov 2026, index outcome +30 / −20, rules exactly as above — 1 Dec 2026):
//   385 signals on 200 of ~247 days (avg 1.9/day, max 4 — the 5-a-day cap never bound). Break-even hit rate is 40%.
//   ORB 132 · 41% · +60 pts | PDH/PDL 110 · 43% · +178 pts (all breakouts; no rejections fired) | Candle 143 · 42% · +194 pts.
//   Halves: Dec–May ORB −30 / PDHL −10 / Candle +114; Jun–Nov ORB +90 / PDHL +188 / Candle +79.
//   By hour: 09:45 bar 36% (−120), 10:xx 46% (+320), 11:xx 39% (−40), 12:xx 49% (+210), 13:xx 48% (+180), 14:xx 33% (−118).
//   10:00–13:59 only: Dec–May PDHL 44% +90, Candle 45% +140, ORB 39% −10; Jun–Nov PDHL 53% +200, Candle 42% +70, ORB 49% +180.
//   Patterns: Tweezer bottom 50% +154, Evening star 53% +100, Bullish engulfing 20% −150 (n=15), Tweezer top 39% −20.
//   Verdict: slightly above break-even on the index (~+1 pt/signal) — after option costs roughly flat. Useful as alerts/context,
//   not a standalone system. Owner to decide on going live and any filter changes.
// + 09:20 morning bias (owner's idea, 1 Dec 2026): WITH 270 · 44% · +578 pts | NO bias day 93 · 35% · −210 | AGAINST 22 · 41% · +64.
//   WITH by half: Dec–May 40% · 0 pts, Jun–Nov 48% · +578. WITH by setup: PDH/PDL 50% +388, Candle 45% +240, ORB 39% −50.
//   WITH + 10:00–13:59: Dec–May 93 · 42% · +90, Jun–Nov 101 · 52% · +630 → 194 signals on 124 days (~0.8/day).
