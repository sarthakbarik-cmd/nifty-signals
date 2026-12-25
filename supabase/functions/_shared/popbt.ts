// "Popular strategies" research (owner 24 Dec 2026) — research only, no orders, no alerts, no live effect.
// Each strategy uses its OWN textbook stop and target (not the owner's guard rules). Signals and exits are read on
// Nifty 50; the trade is 1 lot of the ATM option (CE for long, PE for short), priced with real expired-option candles.
// Rules fixed BEFORE testing:
//   ORB5 / ORB15 / ORB30  range = first 5/15/30 minutes. First 5-min close beyond the range (until 12:59) → trade.
//                         Stop = other side of the range, target = 2 × risk. One trade a day.
//   PDHL                  5-min close crossing the previous day's high (long) / low (short), 09:20–14:00.
//                         Stop = signal candle's low (high), target = 2 × risk.
//   LEVELS                Levels = classic pivots P, R1, R2, S1, S2 + previous day high/low. 5-min close crossing a
//                         level → target = the next level beyond, stop = signal candle's far end; taken only if the
//                         target is at least 2 × the risk. 09:20–14:00.
//   VWAP                  Index has no volume, so VWAP = running mean of typical price from 09:15 (time-weighted).
//                         Long: EMA20 (5-min) rising over 30 min, green 5-min candle that dips to VWAP (+5 pts) and
//                         closes above it; stop = min(low, VWAP) − 5, target = 2 × risk. Short mirrored. 10:00–14:30, ≤ 2 a day.
//   ST                    Supertrend (10, 3) on 5-min candles. Flip up → long, flip down → short, 09:30–14:30.
//                         Exit on the opposite flip (no fixed target).
//   All: one position at a time; everything closed by 15:15. Same-minute stop and target → stop.
// Fills (applied by the caller): decisions at a candle close fill at the open 2 minutes later (1-minute delay);
// stop/target touches fill at the next minute's open; ±1 point slippage each side; ₹80 charges per trade.

export interface Bar { i: number; o: number; h: number; l: number; c: number } // i = minutes since 09:15
export interface Day { date: string; bars: Bar[] }                            // 1-min bars, oldest first
export type Side = "CE" | "PE";
export interface Plan { strat: string; date: string; side: Side; sigI: number; spot: number; stop: number | null; target: number | null; trail?: "ST" }
export interface Exit { exitI: number; mode: "touch" | "close" | "time"; reason: "STOP" | "TARGET" | "FLIP" | "TIME"; spot: number }

export const STRATS = ["ORB5", "ORB15", "ORB30", "PDHL", "LEVELS", "VWAP", "ST"] as const;
// Extra (run only when asked, 24 Dec 2026): Supertrend entries with a stop set AT ENTRY from the day's levels
// (pivots P/R1/R2/S1/S2, previous-day high/low, first-15-minute high/low): long → nearest level ≥ 10 pts below the
// entry close, minus 5 pts (short mirrored); no level within 80 pts → no trade.
//   STL   level stop, otherwise exit on the Supertrend flip / 15:15.
//   STLT  level stop + target at the next level beyond the entry (≥ 10 pts away), otherwise flip / 15:15.
export const EXTRA = ["STL", "STLT", "R920", "R920P", "R920P3", "R920P1", "R920P1R3", "R920PR3", "DHAN3", "MC", "MCN", "SMC1", "SMC2", "SMC3", "SMC4", "SMC5", "SMC7", "OW1A", "OW1B", "OW2A", "OW2B", "OW3", "OW4", "OW5", "OW6"] as const;
// DHAN3 (Dhan 3-indicator setup, owner 25 Dec 2026), 5-min Nifty spot, signal candles 09:30–14:30:
//   Supertrend(10,3) green → calls / red → puts; Fisher Transform(9) crosses its trigger (previous value) in that
//   direction with the value within −1..+1, and no opposite cross in the 3 candles before; ADX(14) above its value
//   2 candles ago. Entry when the NEXT 5-min candle breaks the signal candle's high (low), at the next minute.
//   Stop = lower low (higher high) of the signal and previous candle. Exit: Supertrend flips, or its line is flat
//   for 3 candles after entry, or 15:15. One position at a time.
// 9:20 breakout-retest (owner's video, 24 Dec 2026): range = first 5-min candle (09:15–09:20). After a candle closes
// beyond the range, wait for a retest (a candle's low/high within 5 pts of the broken level), then enter on a candle
// closing back beyond the level — R920: any such candle; R920P / R920P3: only a bullish (bearish) engulfing or a
// hammer (shooting star) on 5-min / 3-min candles. Stop = extreme of the last 2 candles ∓ 2 pts, target = 2 × risk.
// Skip if risk > 60 or < 5 pts. A close beyond the other side cancels that side. One trade a day, setups until 13:00.
// Video version (owner, 24 Dec): R920P1 = 1-min candles, 2R; R920P1R3 = 1-min candles, 3R; R920PR3 = 5-min, 3R.
export const TIME_EXIT = 360; // 15:15
const last = <T>(a: T[]) => a[a.length - 1];

/** 1-min → 5-min bars (bar index b covers minutes 5b … 5b+4; its close is decided at minute 5b+4). */
export function bars5(day: Day): Bar[] { return barsN(day, 5); }
export function barsN(day: Day, n: number): Bar[] {
  const out: Bar[] = [];
  for (const b of day.bars) {
    const k = Math.floor(b.i / n), cur = last(out);
    if (cur && Math.floor(cur.i / n) === k) { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.i = b.i; }
    else out.push({ ...b });
  }
  return out; // .i = last minute inside the bar
}

export function ema(xs: number[], n: number): number[] {
  const k = 2 / (n + 1), out: number[] = [];
  xs.forEach((x, j) => out.push(j ? x * k + out[j - 1] * (1 - k) : x));
  return out;
}

/** Supertrend direction (+1 up / −1 down) per bar, ATR by Wilder. */
export function supertrend(b: Bar[], n = 10, mult = 3): number[] { return supertrendFull(b, n, mult).dir; }
/** Supertrend direction and line (lower band in an uptrend, upper band in a downtrend). */
export function supertrendFull(b: Bar[], n = 10, mult = 3): { dir: number[]; line: number[] } {
  const dir: number[] = [], line: number[] = []; let atr = 0, fu = 0, fl = 0;
  for (let j = 0; j < b.length; j++) {
    const tr = j ? Math.max(b[j].h - b[j].l, Math.abs(b[j].h - b[j - 1].c), Math.abs(b[j].l - b[j - 1].c)) : b[j].h - b[j].l;
    atr = j < n ? (atr * j + tr) / (j + 1) : (atr * (n - 1) + tr) / n;
    const mid = (b[j].h + b[j].l) / 2, up = mid + mult * atr, lo = mid - mult * atr;
    fu = j && (up < fu || b[j - 1].c > fu) ? up : (j ? fu : up);
    fl = j && (lo > fl || b[j - 1].c < fl) ? lo : (j ? fl : lo);
    const prev = j ? dir[j - 1] : 1;
    dir.push(prev === 1 ? (b[j].c < fl ? -1 : 1) : (b[j].c > fu ? 1 : -1));
    line.push(dir[j] === 1 ? fl : fu);
  }
  return { dir, line };
}

/** Ehlers Fisher Transform (n) on the bar midpoint; the trigger is the previous value. */
export function fisher(b: Bar[], n = 9): number[] {
  const out: number[] = []; let v = 0;
  for (let j = 0; j < b.length; j++) {
    const w = b.slice(Math.max(0, j - n + 1), j + 1), hi = Math.max(...w.map((x) => x.h)), lo = Math.min(...w.map((x) => x.l));
    const mid = (b[j].h + b[j].l) / 2;
    v = 0.66 * ((hi > lo ? (mid - lo) / (hi - lo) : 0.5) - 0.5) + 0.67 * v;
    v = Math.max(-0.999, Math.min(0.999, v));
    out.push(0.5 * Math.log((1 + v) / (1 - v)) + 0.5 * (j ? out[j - 1] : 0));
  }
  return out;
}

/** ADX (n), Wilder smoothing. */
export function adx(b: Bar[], n = 14): number[] {
  const out: number[] = []; let tr = 0, pd = 0, md = 0, ax = 0;
  for (let j = 0; j < b.length; j++) {
    if (!j) { out.push(0); continue; }
    const t = Math.max(b[j].h - b[j].l, Math.abs(b[j].h - b[j - 1].c), Math.abs(b[j].l - b[j - 1].c));
    const up = b[j].h - b[j - 1].h, dn = b[j - 1].l - b[j].l;
    const p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0;
    tr = j <= n ? tr + t : tr - tr / n + t; pd = j <= n ? pd + p : pd - pd / n + p; md = j <= n ? md + m : md - md / n + m;
    const dip = tr ? 100 * pd / tr : 0, dim = tr ? 100 * md / tr : 0, dx = dip + dim ? 100 * Math.abs(dip - dim) / (dip + dim) : 0;
    ax = j < 2 * n ? (ax * (j - 1) + dx) / j : (ax * (n - 1) + dx) / n;
    out.push(ax);
  }
  return out;
}

/** Walk Nifty minutes from `fromI` until stop / target / time. */
export function exitFixed(day: Day, p: Plan, fromI: number): Exit {
  for (const b of day.bars) {
    if (b.i < fromI) continue;
    if (b.i >= TIME_EXIT) return { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: b.o };
    const long = p.side === "CE";
    if (p.stop != null && (long ? b.l <= p.stop : b.h >= p.stop)) return { exitI: b.i, mode: "touch", reason: "STOP", spot: p.stop };
    if (p.target != null && (long ? b.h >= p.target : b.l <= p.target)) return { exitI: b.i, mode: "touch", reason: "TARGET", spot: p.target };
  }
  const lb = last(day.bars);
  return { exitI: lb.i, mode: "time", reason: "TIME", spot: lb.c };
}

interface Ctx { prev: Day | null; day: Day; b5: Bar[]; st?: { bars: Bar[]; dir: number[]; line?: number[]; fish?: number[]; adx?: number[] } }

/** All plans for one strategy on one day, honouring "one position at a time" (exit computed with exitFixed / flips). */
export function dayPlans(strat: string, ctx: Ctx): { plan: Plan; exit: Exit }[] {
  const { day, b5, prev } = ctx, out: { plan: Plan; exit: Exit }[] = [];
  let busyUntil = -1;
  const take = (side: Side, bar: Bar, stop: number | null, target: number | null) => {
    const plan: Plan = { strat, date: day.date, side, sigI: bar.i, spot: bar.c, stop, target };
    const exit = exitFixed(day, plan, bar.i + 2);
    out.push({ plan, exit }); busyUntil = exit.exitI + (exit.mode === "close" ? 2 : 1);
  };
  const free = (bar: Bar) => bar.i > busyUntil && bar.i + 2 < TIME_EXIT;

  if (strat.startsWith("ORB")) {
    const n = +strat.slice(3), rng = day.bars.filter((b) => b.i < n);
    if (rng.length < n * 0.8) return out;
    const hi = Math.max(...rng.map((b) => b.h)), lo = Math.min(...rng.map((b) => b.l));
    for (const bar of b5) {
      if (bar.i < n || bar.i > 224) continue;
      if (bar.c > hi) { take("CE", bar, lo, bar.c + 2 * (bar.c - lo)); break; }
      if (bar.c < lo) { take("PE", bar, hi, bar.c - 2 * (hi - bar.c)); break; }
    }
    return out;
  }
  if (strat.startsWith("R920")) {
    const first = day.bars.filter((b) => b.i < 5);
    if (first.length < 4) return out;
    const H = Math.max(...first.map((b) => b.h)), L = Math.min(...first.map((b) => b.l));
    const bs = barsN(day, strat.startsWith("R920P3") ? 3 : strat.startsWith("R920P1") ? 1 : 5), needPat = strat !== "R920";
    const rr = strat.endsWith("R3") ? 3 : 2;
    const st = { up: { broken: false, touched: false, dead: false }, dn: { broken: false, touched: false, dead: false } };
    const bull = (a: Bar, b: Bar) => (a.c < a.o && b.c > b.o && b.c >= a.o && b.o <= a.c) ||
      (b.h > b.l && Math.min(b.o, b.c) - b.l >= 0.6 * (b.h - b.l) && b.c >= b.l + 0.6 * (b.h - b.l));
    const bear = (a: Bar, b: Bar) => (a.c > a.o && b.c < b.o && b.c <= a.o && b.o >= a.c) ||
      (b.h > b.l && b.h - Math.max(b.o, b.c) >= 0.6 * (b.h - b.l) && b.c <= b.h - 0.6 * (b.h - b.l));
    for (let j = 1; j < bs.length; j++) {
      const b = bs[j], a = bs[j - 1];
      if (b.i < 5) continue;
      if (b.i > 224) break;
      if (b.c < L) st.up.dead = true;
      if (b.c > H) st.dn.dead = true;
      // long side
      if (!st.up.dead) {
        if (st.up.broken && b.l <= H + 5) st.up.touched = true;
        if (st.up.broken && st.up.touched && b.c > H && (!needPat || bull(a, b))) {
          const stop = Math.min(a.l, b.l) - 2, risk = b.c - stop;
          if (risk >= 5 && risk <= 60) { take("CE", b, stop, b.c + rr * risk); break; }
        }
        if (!st.up.broken && b.c > H) st.up.broken = true;
      }
      if (!st.dn.dead) {
        if (st.dn.broken && b.h >= L - 5) st.dn.touched = true;
        if (st.dn.broken && st.dn.touched && b.c < L && (!needPat || bear(a, b))) {
          const stop = Math.max(a.h, b.h) + 2, risk = stop - b.c;
          if (risk >= 5 && risk <= 60) { take("PE", b, stop, b.c - rr * risk); break; }
        }
        if (!st.dn.broken && b.c < L) st.dn.broken = true;
      }
    }
    return out;
  }
  if (strat === "DHAN3" && ctx.st?.line && ctx.st.fish && ctx.st.adx) {
    const { bars, dir, line, fish, adx: ax } = ctx.st as Required<NonNullable<Ctx["st"]>>;
    const D = (q: number) => (bars[q] as Bar & { d?: string }).d;
    const cross = (q: number) => (fish[q] > fish[q - 1] && fish[q - 1] <= fish[q - 2] ? 1 : fish[q] < fish[q - 1] && fish[q - 1] >= fish[q - 2] ? -1 : 0);
    for (let j = 5; j < bars.length - 1; j++) {
      const sig = bars[j];
      if (D(j) !== day.date || D(j + 1) !== day.date || sig.i < 15 || sig.i > 315 || sig.i <= busyUntil) continue;
      const s = dir[j], c = cross(j);
      if (c !== s || Math.abs(fish[j]) > 1 || [1, 2, 3].some((k) => cross(j - k) === -s) || !(ax[j] > ax[j - 2])) continue;
      const long = s > 0, lvl = long ? sig.h : sig.l, nb = bars[j + 1];
      const brk = day.bars.find((m) => m.i > sig.i && m.i <= nb.i && (long ? m.h > lvl : m.l < lvl));
      if (!brk || brk.i + 1 >= TIME_EXIT) continue;
      const stop = long ? Math.min(sig.l, bars[j - 1].l) : Math.max(sig.h, bars[j - 1].h);
      const entryI = brk.i + 1;
      // first 5-min close after entry where Supertrend flips or its line has been flat for 3 candles (all after the signal)
      let closeExit: Exit | null = null;
      for (let q = j + 1; q < bars.length && D(q) === day.date; q++) {
        if (bars[q].i < entryI) continue;
        if (bars[q].i + 2 >= TIME_EXIT) break;
        if (dir[q] !== s) { closeExit = { exitI: bars[q].i, mode: "close", reason: "FLIP", spot: bars[q].c }; break; }
        if (q - 2 > j && line[q] === line[q - 1] && line[q - 1] === line[q - 2]) { closeExit = { exitI: bars[q].i, mode: "close", reason: "FLIP", spot: bars[q].c }; break; }
      }
      let exit: Exit | null = null;
      for (const m of day.bars) {
        if (m.i < entryI) continue;
        if (m.i >= TIME_EXIT) { exit = { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: m.o }; break; }
        if (long ? m.l <= stop : m.h >= stop) { exit = { exitI: m.i, mode: "touch", reason: "STOP", spot: stop }; break; }
        if (closeExit && m.i === closeExit.exitI) { exit = closeExit; break; }
      }
      if (!exit) { const lb = last(day.bars); exit = { exitI: lb.i, mode: "time", reason: "TIME", spot: lb.c }; }
      out.push({ plan: { strat, date: day.date, side: long ? "CE" : "PE", sigI: brk.i - 1, spot: lvl, stop, target: null, trail: "ST" }, exit });
      busyUntil = exit.exitI + (exit.mode === "close" ? 2 : 1);
    }
    return out;
  }
  if (strat.startsWith("SMC") && ctx.st) return smcPlans(strat, day, ctx.st.bars as (Bar & { d?: string })[], free, take, out);
  if (!prev || prev.bars.length < 300) return out;
  if (strat.startsWith("OW")) return ownerPlans(strat, day, prev, b5);
  const pH = Math.max(...prev.bars.map((b) => b.h)), pL = Math.min(...prev.bars.map((b) => b.l)), pC = last(prev.bars).c;

  if (strat === "PDHL" || strat === "LEVELS") {
    const P = (pH + pL + pC) / 3;
    const levels = strat === "PDHL" ? [pL, pH] : [P, 2 * P - pL, P + (pH - pL), 2 * P - pH, P - (pH - pL), pH, pL].sort((a, b) => a - b);
    for (let j = 1; j < b5.length; j++) {
      const bar = b5[j], pc = b5[j - 1].c;
      if (bar.i < 5 || bar.i > 285 || !free(bar)) continue;
      const up = levels.find((L) => pc <= L && bar.c > L), dn = levels.find((L) => pc >= L && bar.c < L);
      if (up != null) {
        const stop = bar.l, risk = bar.c - stop;
        if (risk <= 0) continue;
        if (strat === "PDHL") { if (up === pH) take("CE", bar, stop, bar.c + 2 * risk); continue; }
        const tgt = levels.find((L) => L > bar.c);
        if (tgt != null && tgt - bar.c >= 2 * risk) take("CE", bar, stop, tgt);
      } else if (dn != null) {
        const stop = bar.h, risk = stop - bar.c;
        if (risk <= 0) continue;
        if (strat === "PDHL") { if (dn === pL) take("PE", bar, stop, bar.c - 2 * risk); continue; }
        const tgt = [...levels].reverse().find((L) => L < bar.c);
        if (tgt != null && bar.c - tgt >= 2 * risk) take("PE", bar, stop, tgt);
      }
    }
    return out;
  }
  if (strat === "VWAP") {
    let sum = 0, n = 0; const vw = new Map<number, number>();
    for (const b of day.bars) { sum += (b.h + b.l + b.c) / 3; n++; vw.set(b.i, sum / n); }
    const e = ema(b5.map((b) => b.c), 20);
    let count = 0;
    for (let j = 6; j < b5.length && count < 2; j++) {
      const bar = b5[j], v = vw.get(bar.i);
      if (v == null || bar.i < 45 || bar.i > 315 || !free(bar)) continue;
      if (e[j] > e[j - 6] && bar.c > v && bar.c > bar.o && bar.l <= v + 5) {
        const stop = Math.min(bar.l, v) - 5; take("CE", bar, stop, bar.c + 2 * (bar.c - stop)); count++;
      } else if (e[j] < e[j - 6] && bar.c < v && bar.c < bar.o && bar.h >= v - 5) {
        const stop = Math.max(bar.h, v) + 5; take("PE", bar, stop, bar.c - 2 * (stop - bar.c)); count++;
      }
    }
    return out;
  }
  if ((strat === "STL" || strat === "STLT") && ctx.st) {
    const P = (pH + pL + pC) / 3, rng = day.bars.filter((b) => b.i < 15);
    const lv = [P, 2 * P - pL, P + (pH - pL), 2 * P - pH, P - (pH - pL), pH, pL,
      ...(rng.length ? [Math.max(...rng.map((b) => b.h)), Math.min(...rng.map((b) => b.l))] : [])].sort((a, b) => a - b);
    const { bars, dir } = ctx.st;
    const today = bars.map((b, j) => ({ b: b as Bar & { d?: string }, j })).filter((x) => x.b.d === day.date);
    for (const { b: bar, j } of today) {
      if (j < 1 || bar.i < 15 || bar.i > 315 || !free(bar) || dir[j] === dir[j - 1]) continue;
      const long = dir[j] > 0, side: Side = long ? "CE" : "PE";
      const below = lv.filter((L) => L <= bar.c - 10), above = lv.filter((L) => L >= bar.c + 10);
      const stopLv = long ? below[below.length - 1] : above[0];
      if (stopLv == null || Math.abs(bar.c - stopLv) > 80) continue;
      const stop = long ? stopLv - 5 : stopLv + 5;
      const target = strat === "STLT" ? (long ? above[0] : below[below.length - 1]) ?? null : null;
      const flipAt = new Set(today.filter((x) => x.j > j && dir[x.j] !== dir[j]).map((x) => x.b.i));
      const firstFlip = Math.min(...flipAt, 9999);
      let exit: Exit | null = null;
      for (const m of day.bars) {
        if (m.i < bar.i + 2) continue;
        if (m.i >= TIME_EXIT) { exit = { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: m.o }; break; }
        if (long ? m.l <= stop : m.h >= stop) { exit = { exitI: m.i, mode: "touch", reason: "STOP", spot: stop }; break; }
        if (target != null && (long ? m.h >= target : m.l <= target)) { exit = { exitI: m.i, mode: "touch", reason: "TARGET", spot: target }; break; }
        if (m.i === firstFlip && m.i + 2 < TIME_EXIT) { exit = { exitI: m.i, mode: "close", reason: "FLIP", spot: m.c }; break; }
      }
      if (!exit) { const lb = last(day.bars); exit = { exitI: lb.i, mode: "time", reason: "TIME", spot: lb.c }; }
      out.push({ plan: { strat, date: day.date, side, sigI: bar.i, spot: bar.c, stop, target, trail: "ST" }, exit });
      busyUntil = exit.exitI + (exit.mode === "close" ? 2 : 1);
    }
    return out;
  }
  if (strat === "ST" && ctx.st) {
    const { bars, dir } = ctx.st;
    const idx = new Map<string, number>(); // index of today's 5-min bars in the multi-day series
    bars.forEach((b, j) => { if ((b as Bar & { d?: string }).d === day.date) idx.set(String(b.i), j); });
    for (const bar of b5) {
      const j = idx.get(String(bar.i));
      if (j == null || j < 1 || bar.i < 15 || bar.i > 315 || !free(bar) || dir[j] === dir[j - 1]) continue;
      const side: Side = dir[j] > 0 ? "CE" : "PE";
      let exit: Exit = { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: last(day.bars).c };
      for (let q = j + 1; q < bars.length && (bars[q] as Bar & { d?: string }).d === day.date; q++) {
        if (bars[q].i + 2 >= TIME_EXIT) break;
        if (dir[q] !== dir[j]) { exit = { exitI: bars[q].i, mode: "close", reason: "FLIP", spot: bars[q].c }; break; }
      }
      const tb = day.bars.find((b) => b.i === TIME_EXIT); if (exit.reason === "TIME" && tb) exit.spot = tb.o;
      out.push({ plan: { strat, date: day.date, side, sigI: bar.i, spot: bar.c, stop: null, target: null, trail: "ST" }, exit });
      busyUntil = exit.exitI + (exit.mode === "close" ? 2 : 1);
    }
  }
  return out;
}

/** Option fill minutes for a plan + exit (1-minute delay on close decisions, next minute on touches). */
export const entryMinute = (p: Plan) => p.sigI + 2;
export const exitMinute = (x: Exit) => (x.mode === "time" ? TIME_EXIT : x.exitI + (x.mode === "close" ? 2 : 1));
export const hhmm = (i: number) => { const t = 555 + i; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };

// ---------------------------------------------------------------------------------------------------------------
// MC — Dhan masterclass Strategy 1 (Dr. Gokul Chhabra; owner 25 Dec 2026). Signals on 3-min Nifty FUTURES (current
// month, real volume); options priced from the Nifty spot strike. Rules fixed in RESEARCH_QUEUE.md:
//   signal candles 09:45–14:30; CE when a 3-min close is above session VWAP, VWMA(20) and Supertrend(10,3) is green,
//   fresh (the candle before was not already aligned); PE mirrored. Stop = a 3-min close beyond the Supertrend line
//   (= flip). R = |close − Supertrend line| at the signal; once futures reach +1R the stop moves to cost (touch),
//   Supertrend flip still exits; 15:15 time exit. After a cost exit, one re-entry while Supertrend keeps the same
//   colour: a candle dips to VWMA (low ≤ VWMA, high ≥ VWMA for PE) and closes back with all three aligned.
export interface VBar extends Bar { v: number; d: string }

export function mcIndicators(b: VBar[]): { vwap: number[]; vwma: number[]; dir: number[]; line: number[] } {
  const vwap: number[] = [], vwma: number[] = [];
  let pv = 0, vv = 0;
  for (let j = 0; j < b.length; j++) {
    if (!j || b[j].d !== b[j - 1].d) { pv = 0; vv = 0; }
    const tp = (b[j].h + b[j].l + b[j].c) / 3; pv += tp * b[j].v; vv += b[j].v;
    vwap.push(vv ? pv / vv : tp);
    const w = b.slice(Math.max(0, j - 19), j + 1), sv = w.reduce((a, x) => a + x.v, 0);
    vwma.push(sv ? w.reduce((a, x) => a + x.c * x.v, 0) / sv : w.reduce((a, x) => a + x.c, 0) / w.length);
  }
  const st = supertrendFull(b);
  return { vwap, vwma, dir: st.dir, line: st.line };
}

/** f1 = today's 1-min futures bars; fb/ind = multi-day 3-min futures bars and indicators; day = Nifty spot (strike + report). */
export function mcPlans(strat: string, day: Day, f1: Bar[], fb: VBar[], ind: ReturnType<typeof mcIndicators>): { plan: Plan; exit: Exit }[] {
  const out: { plan: Plan; exit: Exit }[] = [];
  const { vwap, vwma, dir, line } = ind;
  const spotAt = (i: number) => (day.bars.find((b) => b.i >= i) ?? last(day.bars))?.c ?? 0;
  const align = (q: number) => (fb[q].c > vwap[q] && fb[q].c > vwma[q] && dir[q] > 0 ? 1 : fb[q].c < vwap[q] && fb[q].c < vwma[q] && dir[q] < 0 ? -1 : 0);
  let busyUntil = -1, reentry = 0; // reentry: direction allowed for one VWMA-pullback re-entry
  for (let j = 1; j < fb.length; j++) {
    const sig = fb[j];
    if (sig.d !== day.date) continue;
    if (reentry && dir[j] !== reentry) reentry = 0;
    if (sig.i < 30 || sig.i > 315 || sig.i <= busyUntil) continue;
    const a = align(j);
    if (!a) continue;
    const fresh = align(j - 1) !== a || fb[j - 1].d !== sig.d;
    const pull = reentry === a && (a > 0 ? sig.l <= vwma[j] : sig.h >= vwma[j]);
    if (!fresh && !pull) continue;
    if (pull) reentry = 0;
    const long = a > 0, entry = sig.c, R = Math.abs(entry - line[j]);
    if (R <= 0) continue;
    // Supertrend flip (3-min close) after the signal
    let flipI = 9999, flipQ = -1;
    for (let q = j + 1; q < fb.length && fb[q].d === day.date; q++) if (dir[q] !== dir[j]) { flipI = fb[q].i; flipQ = q; break; }
    let be = false, exit: Exit | null = null;
    for (const m of f1) {
      if (m.i < sig.i + 2) continue;
      if (m.i >= TIME_EXIT) { exit = { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: spotAt(TIME_EXIT) }; break; }
      if (be && (long ? m.l <= entry : m.h >= entry)) { exit = { exitI: m.i, mode: "touch", reason: "STOP", spot: spotAt(m.i) }; break; }
      if (!be && (long ? m.h >= entry + R : m.l <= entry - R)) be = true;
      if (m.i === flipI && flipI + 2 < TIME_EXIT) { exit = { exitI: m.i, mode: "close", reason: "FLIP", spot: spotAt(m.i) }; break; }
    }
    if (!exit) exit = { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: spotAt(TIME_EXIT) };
    out.push({ plan: { strat, date: day.date, side: long ? "CE" : "PE", sigI: sig.i, spot: spotAt(sig.i), stop: line[j], target: null, trail: "ST" }, exit });
    busyUntil = exit.exitI + (exit.mode === "close" ? 2 : 1);
    reentry = exit.reason === "STOP" && strat === "MC" ? a : 0; // cost exit → one pullback re-entry (MC only; MCN = none)
    void flipQ;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// SMC / ICT (Neeraj Joshi video; owner 24–25 Dec 2026), objective versions fixed in RESEARCH_QUEUE.md. Nifty spot,
// higher timeframes built from 5-min bars (15m, 1H from 09:15, 4H = 09:15–13:15 / 13:15–15:30). Signal candles
// 09:30–14:30, entry on the close (option fill 2 minutes later), stop as below, target 2R, risk 5–80 pts, one
// position at a time, 15:15 exit.
type DB = Bar & { d?: string };
export function aggBars(b: DB[], n: number): DB[] {
  const out: DB[] = [];
  for (const x of b) {
    const cur = out[out.length - 1];
    if (cur && cur.d === x.d && Math.floor(cur.i / n) === Math.floor(x.i / n)) { cur.h = Math.max(cur.h, x.h); cur.l = Math.min(cur.l, x.l); cur.c = x.c; cur.i = x.i; }
    else out.push({ ...x });
  }
  return out;
}
const swingHi = (b: DB[], p: number) => p >= 2 && p + 2 < b.length && b[p].h > b[p - 1].h && b[p].h > b[p - 2].h && b[p].h >= b[p + 1].h && b[p].h >= b[p + 2].h;
const swingLo = (b: DB[], p: number) => p >= 2 && p + 2 < b.length && b[p].l < b[p - 1].l && b[p].l < b[p - 2].l && b[p].l <= b[p + 1].l && b[p].l <= b[p + 2].l;

function smcPlans(strat: string, day: Day, b5: DB[], free: (b: Bar) => boolean,
  take: (side: Side, bar: Bar, stop: number | null, target: number | null) => void, out: { plan: Plan; exit: Exit }[]) {
  const T = (x: DB) => x.d === day.date && x.i >= 15 && x.i <= 315;
  const go = (long: boolean, bar: DB, stop: number) => {
    const r = long ? bar.c - stop : stop - bar.c;
    if (r < 5 || r > 80 || !free(bar)) return false;
    take(long ? "CE" : "PE", bar, stop, long ? bar.c + 2 * r : bar.c - 2 * r); return true;
  };
  // 4 liquidity sweep (15m swings) / 5 fractal (4H swings from earlier days, signal on 5m)
  if (strat === "SMC4" || strat === "SMC5") {
    const sw = strat === "SMC4" ? aggBars(b5, 15) : aggBars(b5, 240);
    const sig = strat === "SMC4" ? sw : b5;
    for (let j = 0; j < sig.length; j++) {
      const bar = sig[j]; if (!T(bar)) continue;
      // candidate levels: confirmed swings (2 bars each side complete before this bar), not yet swept
      const done = sw.filter((x, p) => p + 2 < sw.length && (sw[p + 2].d! < bar.d! || (sw[p + 2].d === bar.d && sw[p + 2].i < bar.i - (strat === "SMC4" ? 0 : 1e9))));
      const idx = (x: DB) => sw.indexOf(x);
      let fired = false;
      for (let q = done.length - 1; q >= Math.max(0, done.length - 40) && !fired; q--) {
        const p = idx(done[q]);
        const after = (lv: number, hi: boolean) => b5.some((x) => (x.d! > sw[p].d! || (x.d === sw[p].d && x.i > sw[p + 2].i)) && (x.d! < bar.d! || (x.d === bar.d && x.i < bar.i - (strat === "SMC4" ? 14 : 4))) && (hi ? x.h > lv : x.l < lv));
        if (swingHi(sw, p) && bar.h > sw[p].h && bar.c < sw[p].h && !after(sw[p].h, true)) fired = go(false, bar, bar.h + 2);
        else if (swingLo(sw, p) && bar.l < sw[p].l && bar.c > sw[p].l && !after(sw[p].l, false)) fired = go(true, bar, bar.l - 2);
      }
    }
    return out;
  }
  // 2 CRT on 1H: candle sweeps the previous hour's high (low) and closes back inside its range
  if (strat === "SMC2") {
    const h1 = aggBars(b5, 60);
    for (let j = 1; j < h1.length; j++) {
      const a = h1[j - 1], c = h1[j]; if (!T(c)) continue;
      if (c.h > a.h && c.c < a.h && c.c > a.l) go(false, c, c.h + 2);
      else if (c.l < a.l && c.c > a.l && c.c < a.h) go(true, c, c.l - 2);
    }
    return out;
  }
  // 3 CISD on 5m: ≥3 same-colour candles moving ≥25 pts; line = open of the run; a close beyond the line within 6
  // candles = CISD; entry on a retest within the next 6 candles (touch line ± 2, close back beyond); stop = run extreme ± 2
  if (strat === "SMC3") {
    for (let k = 3; k < b5.length; k++) {
      if (b5[k].d !== day.date) continue;
      const up = (x: DB) => x.c > x.o, dn = (x: DB) => x.c < x.o;
      for (const bull of [true, false]) {
        const col = bull ? up : dn;
        if (!col(b5[k]) || (k + 1 < b5.length && col(b5[k + 1]))) continue; // k = last candle of the run
        let f = k; while (f - 1 >= 0 && b5[f - 1].d === day.date && col(b5[f - 1])) f--;
        if (k - f + 1 < 3 || Math.abs(b5[k].c - b5[f].o) < 25) continue;
        const line = b5[f].o, ext = bull ? Math.max(...b5.slice(f, k + 1).map((x) => x.h)) : Math.min(...b5.slice(f, k + 1).map((x) => x.l));
        let m = -1;
        for (let q = k + 1; q <= k + 6 && q < b5.length && b5[q].d === day.date; q++) if (bull ? b5[q].c < line : b5[q].c > line) { m = q; break; }
        if (m < 0) continue;
        for (let q = m + 1; q <= m + 6 && q < b5.length && b5[q].d === day.date; q++) {
          const x = b5[q];
          if (bull ? x.h >= line - 2 && x.c < line : x.l <= line + 2 && x.c > line) { if (T(x)) go(!bull, x, bull ? Math.max(ext, x.h) + 2 : Math.min(ext, x.l) - 2); break; }
        }
      }
    }
    return out;
  }
  // 1 FVG (1H gap ≥ 10 pts) and 7 order block (1H) → 15m return into the zone, closing back in the trend direction
  if (strat === "SMC1" || strat === "SMC7") {
    const h1 = aggBars(b5, 60), m15 = aggBars(b5, 15);
    const zones: { long: boolean; top: number; bot: number; ready: DB; used: boolean }[] = [];
    for (let j = 2; j < h1.length; j++) {
      if (strat === "SMC1") {
        const a = h1[j - 2], c = h1[j];
        if (c.l - a.h >= 10) zones.push({ long: true, top: c.l, bot: a.h, ready: c, used: false });
        if (a.l - c.h >= 10) zones.push({ long: false, top: a.l, bot: c.h, ready: c, used: false });
      } else {
        const k = h1[j - 1], n = h1[j], avg = h1.slice(Math.max(0, j - 11), j - 1).reduce((s2, x) => s2 + x.h - x.l, 0) / Math.max(1, Math.min(10, j - 1));
        if (n.h - n.l < 1.5 * avg) continue;
        if (k.c < k.o && n.c > k.h) zones.push({ long: true, top: k.h, bot: k.l, ready: n, used: false });
        if (k.c > k.o && n.c < k.l) zones.push({ long: false, top: k.h, bot: k.l, ready: n, used: false });
      }
    }
    const before = (z: DB, x: DB) => z.d! < x.d! || (z.d === x.d && z.i < x.i);
    // walk every 15m bar (earlier days too) so zones already broken or already tapped are retired; trades only today
    for (const x of m15) {
      if (x.d! > day.date) break;
      for (const z of zones) {
        if (z.used || !before(z.ready, x)) continue;
        if (z.long ? x.c < z.bot : x.c > z.top) { z.used = true; continue; } // closed through → invalid
        if (z.long && x.l <= z.top && x.c > x.o && x.c > z.bot) { z.used = true; if (T(x)) go(true, x, z.bot - (strat === "SMC1" ? 5 : 2)); }
        else if (!z.long && x.h >= z.bot && x.c < x.o && x.c < z.top) { z.used = true; if (T(x)) go(false, x, z.top + (strat === "SMC1" ? 5 : 2)); }
      }
    }
    return out;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Owner's ideas (25 Dec 2026), rules fixed in RESEARCH_QUEUE.md before testing. Nifty spot; the base exit is 15:15
// (exit variants on the OPTION price are applied by popbt/index.ts); plan.target = a Nifty level for the "level" variant.
//   OW1A 5-min close below PDL → PE · OW1B after that, a 5-min close back above PDL → CE (level target PDH)
//   OW2A 5-min close above PDH → CE · OW2B after that, a 5-min close back below PDH → PE (level target PDL)
//   OW3 gap up (open ≥ PDC + 50) → PE at 09:16 · OW4 gap down (open ≤ PDC − 50) → CE at 09:16
//   OW5 gap-up day: after 09:30 a 5-min close above the first-15-min high → CE, below its low → PE (first one)
//   OW6 no-trade-zone day (09:20 price inside CPR or within ±20 of PDC): Nifty touches PDL → CE, PDH → PE (target P)
// Signals 09:20–14:30 (except OW3/OW4), one trade per idea per day.
export function ownerPlans(strat: string, day: Day, prev: Day, b5: Bar[]): { plan: Plan; exit: Exit }[] {
  const pH = Math.max(...prev.bars.map((b) => b.h)), pL = Math.min(...prev.bars.map((b) => b.l)), pC = last(prev.bars).c;
  const open = day.bars[0]?.o; if (open == null) return [];
  const tb = day.bars.find((b) => b.i === TIME_EXIT);
  const timeExit: Exit = { exitI: TIME_EXIT, mode: "time", reason: "TIME", spot: tb?.o ?? last(day.bars).c };
  const mk = (side: Side, sigI: number, spot: number, target: number | null) =>
    [{ plan: { strat, date: day.date, side, sigI, spot, stop: null, target }, exit: timeExit }];
  const win = (b: Bar) => b.i >= 9 && b.i <= 315;
  if (strat === "OW3") return open >= pC + 50 ? mk("PE", -1, open, null) : [];
  if (strat === "OW4") return open <= pC - 50 ? mk("CE", -1, open, null) : [];
  if (strat === "OW1A" || strat === "OW2A") {
    const hit = b5.find((b) => win(b) && (strat === "OW1A" ? b.c < pL : b.c > pH));
    return hit ? mk(strat === "OW1A" ? "PE" : "CE", hit.i, hit.c, null) : [];
  }
  if (strat === "OW1B" || strat === "OW2B") {
    const lo = strat === "OW1B";
    const brk = b5.findIndex((b) => win(b) && (lo ? b.c < pL : b.c > pH));
    if (brk < 0) return [];
    const back = b5.slice(brk + 1).find((b) => win(b) && (lo ? b.c > pL : b.c < pH));
    return back ? mk(lo ? "CE" : "PE", back.i, back.c, lo ? pH : pL) : [];
  }
  if (strat === "OW5") {
    if (open < pC + 50) return [];
    const f = day.bars.filter((b) => b.i < 15); if (f.length < 10) return [];
    const h15 = Math.max(...f.map((b) => b.h)), l15 = Math.min(...f.map((b) => b.l));
    const hit = b5.find((b) => b.i >= 15 && b.i <= 315 && (b.c > h15 || b.c < l15));
    return hit ? mk(hit.c > h15 ? "CE" : "PE", hit.i, hit.c, null) : [];
  }
  if (strat === "OW6") {
    const P = (pH + pL + pC) / 3; let bc = (pH + pL) / 2, tc = 2 * P - bc; if (bc > tc) [bc, tc] = [tc, bc];
    const p920 = day.bars.find((b) => b.i >= 5)?.o; if (p920 == null) return [];
    if (!((p920 >= bc && p920 <= tc) || (p920 >= pC - 20 && p920 <= pC + 20))) return [];
    const m = day.bars.find((b) => b.i >= 5 && b.i <= 315 && (b.l <= pL || b.h >= pH));
    if (!m) return [];
    const ce = m.l <= pL; // touch → fill at the next minute's open (sigI = minute − 1 → entry = minute + 1)
    return mk(ce ? "CE" : "PE", m.i - 1, ce ? pL : pH, P);
  }
  return [];
}
