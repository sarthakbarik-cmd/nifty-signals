// L2 simulator (owner 25 Dec 2026) — research only, no orders. Replays the owner's FIRST real trade of each day with the
// proposed "one trade, 2 lots" exit plan, on the option's and Nifty's saved 1-min candles:
//   Stage 1 (both lots): level stop on Nifty (nearest day level ≥ gap pts behind the entry spot, ∓ buffer) and/or a hard
//     ₹ cap on the option (GTT on Upstox); optional theta stop (no cost-to-cost within N minutes → exit).
//   Stage 2 cost-to-cost: Nifty reaches the next level ahead (≥ gap pts) OR the option gains +ctcPts → lot 1 booked
//     (if partial), lot 2's stop → entry + 1.5 (charges).
//   Stage 3: lot 2 trails by levels (each further level crossed → stop at the previous level) or is held; 15:15 exit.
// Fills: an option-price touch (cap, cost stop, option ctc) fills at that price (or the open if it gapped through) ∓ 0.5;
// a Nifty-level event in minute m fills at the option's open of minute m+1 ∓ 0.5 (the server reacts after the minute).
import { legCharges } from "./practice.ts";

export interface C1 { t: string; o: number; h: number; l: number; c: number }
export interface Levels { p: number; bc: number; tc: number; r1: number; r2: number; s1: number; s2: number; pdh: number; pdl: number; max_call_oi?: number | null; max_put_oi?: number | null }
export interface SimTrade { date: string; side: "CE" | "PE"; entryHHMM: string; entry: number; opt: C1[]; nifty: C1[]; levels: Levels }
export interface L2Cfg {
  name: string; lots: number; lot: number;
  levelStop: boolean; buffer: number; gap: number; maxStopPts?: number; // skip level stop if farther than this (Nifty pts) → cap only
  capRs: number | null;                                                 // hard ₹ cap for the whole position (both lots)
  ctc: "level" | "opt"; ctcPts: number;                                 // cost-to-cost trigger
  partial: boolean;                                                     // book lot 1 at cost-to-cost
  trail: "levels" | "hold";                                             // lot 2 after cost-to-cost
  thetaMin: number | null; oiLevels: boolean; slip: number; endHHMM: string;
}
export interface LegOut { exit: number; at: string; why: string; rs: number }
export interface SimOut { date: string; side: string; entry: number; spot: number; stop: number | null; legs: LegOut[]; rs: number; ctc: boolean }

const hm = (t: string) => t.slice(11, 16);
const r2 = (x: number) => Math.round(x * 100) / 100;
export const netLeg = (entry: number, exit: number, lot: number) =>
  Math.round((exit - entry) * lot - legCharges(entry * lot, "BUY").total - legCharges(exit * lot, "SELL").total);
const addMin = (h: string, n: number) => { const m = +h.slice(0, 2) * 60 + +h.slice(3, 5) + n; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

export function simulateL2(tr: SimTrade, cfg: L2Cfg): SimOut | null {
  const long = tr.side === "CE"; // option is always bought; CE profits when Nifty rises
  const dirN = long ? 1 : -1;
  const optBy = new Map(tr.opt.map((k) => [hm(k.t), k]));
  const nifBy = new Map(tr.nifty.map((k) => [hm(k.t), k]));
  const spot = nifBy.get(tr.entryHHMM)?.c;
  if (spot == null) return null;
  const L = tr.levels;
  const lv = [L.p, L.bc, L.tc, L.r1, L.r2, L.s1, L.s2, L.pdh, L.pdl, ...(cfg.oiLevels ? [L.max_call_oi, L.max_put_oi] : [])]
    .filter((x): x is number => typeof x === "number" && x > 0).sort((a, b) => a - b);
  const behind = (x: number) => (long ? lv.filter((v) => v <= x - cfg.gap).pop() : lv.find((v) => v >= x + cfg.gap));
  const ahead = (x: number) => (long ? lv.find((v) => v >= x + cfg.gap) : lv.filter((v) => v <= x - cfg.gap).pop());
  let nStop: number | null = null;
  if (cfg.levelStop) {
    const b = behind(spot);
    if (b != null && (cfg.maxStopPts == null || Math.abs(spot - b) <= cfg.maxStopPts)) nStop = b - dirN * cfg.buffer;
  }
  const capPx = cfg.capRs != null ? tr.entry - cfg.capRs / (cfg.lots * cfg.lot) : null;
  let nextLv = ahead(spot);
  const minutes = tr.opt.map((k) => hm(k.t)).filter((h) => h > tr.entryHHMM && h <= cfg.endHHMM).sort();
  const legs: LegOut[] = [];
  let open = cfg.lots, ctc = false, costPx = tr.entry + 1.5, trailN: number | null = null, pendingNifty: string | null = null, reached: number | null = null;
  const close = (n: number, px: number, at: string, why: string) => {
    const exit = r2(Math.max(0.05, px));
    for (let i = 0; i < n; i++) legs.push({ exit, at, why, rs: netLeg(tr.entry, exit, cfg.lot) });
    open -= n;
  };
  for (const h of minutes) {
    const o = optBy.get(h)!, nf = nifBy.get(h);
    // a Nifty-level exit decided in the previous minute fills at this minute's open
    if (pendingNifty) { close(open, o.o - cfg.slip, h, pendingNifty); break; }
    // option-price stops first (resting orders on Upstox)
    if (!ctc && capPx != null && o.l <= capPx) { close(open, Math.min(o.o, capPx) - cfg.slip, h, "CAP"); break; }
    if (ctc && o.l <= costPx) { close(open, Math.min(o.o, costPx) - cfg.slip, h, "COST"); break; }
    // cost-to-cost
    if (!ctc) {
      const hitOpt = cfg.ctc === "opt" && o.h >= tr.entry + cfg.ctcPts;
      const hitLv = cfg.ctc === "level" && nf && nextLv != null && (long ? nf.h >= nextLv : nf.l <= nextLv);
      if (hitOpt || hitLv) {
        ctc = true;
        const px = hitOpt ? tr.entry + cfg.ctcPts : (optBy.get(addMin(h, 1))?.o ?? o.c);
        if (cfg.partial && open > 1) close(1, hitOpt ? px : px - cfg.slip, hitOpt ? h : addMin(h, 1), "CTC");
        trailN = nStop; // keep the level stop (cost stop protects at entry) until the first trail step
        if (hitLv && nextLv != null) { reached = nextLv; nextLv = ahead(nextLv); }
        continue;
      }
    }
    if (!nf) continue;
    // Nifty-level stop (stage 1) / trail (stage 3)
    const nS = ctc ? trailN : nStop;
    if (nS != null && (long ? nf.l <= nS : nf.h >= nS)) { pendingNifty = ctc ? "TRAIL" : "LEVEL"; continue; }
    if (ctc && cfg.trail === "levels" && nextLv != null && (long ? nf.h >= nextLv : nf.l <= nextLv)) {
      if (reached != null) trailN = reached - dirN * cfg.buffer; // stop to the level crossed before this one
      reached = nextLv; nextLv = ahead(nextLv);
    }
    // theta stop: no cost-to-cost within N minutes → exit at this minute's close
    if (!ctc && cfg.thetaMin != null && h >= addMin(tr.entryHHMM, cfg.thetaMin)) { close(open, o.c - cfg.slip, h, "THETA"); break; }
  }
  if (open > 0) {
    const lastH = minutes[minutes.length - 1], k = lastH ? optBy.get(lastH) : undefined;
    if (!k) return null;
    close(open, k.c - cfg.slip, lastH, "TIME");
  }
  return { date: tr.date, side: tr.side, entry: tr.entry, spot, stop: nStop, legs, rs: legs.reduce((a, l) => a + l.rs, 0), ctc };
}
