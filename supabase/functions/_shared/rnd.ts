// Research only (owner 27 Dec 2026): random-entry comparison. Rules fixed in RESEARCH_QUEUE.md before testing. Pure apart from the injected `load`: no orders.
import type { Candle } from "./candles.ts";
import { hm, strikeNear } from "./dd.ts";
import { atmStrike, closeAt, LOT } from "./optbt.ts";
import { legCharges } from "./practice.ts";
import type { Side } from "./strategy.ts";
import { candleSlot } from "./time.ts";
import { holdTrend } from "./trn.ts";
import { simulateHold } from "./trv2.ts";
import { net, type PathMin, TWO, twoSl } from "./twosl.ts";

export type Setup = "TR" | "BF" | "DD" | "FB" | "TH"; // TH = Trend Rider held for the trend (trn.ts) · // FB = failed breakout (30 Dec 2026): DD's exit, ATM strike
export const DRAWS = 8;
const mins = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
/** Seeded generator, so a re-run gives the same draws. */
export function rng(seed: string): () => number {
  let h = 2166136261; for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), 1 | h); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** `n` different entry minutes from the setup's window. */
export function drawMinutes(setup: Setup, r: () => number, n = DRAWS): string[] {
  const [a, b, step] = setup === "TR" || setup === "TH" ? [570, 884, 1] : setup === "BF" ? [660, 855, 1] : setup === "FB" ? [585, 870, 5] : [560, 870, 5], out = new Set<number>();
  while (out.size < n) out.add(a + step * Math.floor(r() * ((b - a) / step + 1)));
  return [...out].sort((x, y) => x - y).map(hm);
}
export interface Day { day: string; oneMin: Candle[]; b5: { end: number; dir: number }[]; load: (strike: number, side: Side) => Promise<Candle[]> }
/** Net rupees of one entry at `slot`, or null without option prices. `entry` = Nifty entry price (default: the minute's open), `R` = SL distance in Nifty points (TR, BF). */
export async function trade(setup: Setup, d: Day, slot: string, side: Side, R: number, entry?: number): Promise<number | null> {
  const k = d.oneMin.find((c) => candleSlot(c.t) === slot); if (!k) return null;
  const dir = side === "CE" ? 1 : -1, e = entry ?? k.o;
  if (setup === "DD" || setup === "FB") {
    const i = d.b5.findIndex((b) => b.end === mins(slot)); if (i < 0) return null;
    const q = d.b5.findIndex((b, j) => j > i && b.end < 915 && b.dir !== d.b5[i].dir), exit = q < 0 ? "15:14" : hm(d.b5[q].end);
    const strike = setup === "FB" ? atmStrike(e) : await strikeNear(atmStrike(e), side, e / 100, async (s) => closeAt(await d.load(s, side), d.day, hm(mins(slot) - 1))); if (strike == null) return null;
    const oc = await d.load(strike, side), a = closeAt(oc, d.day, slot), z = closeAt(oc, d.day, exit);
    return a == null || z == null ? null : Math.round(net(a + TWO.slip, Math.max(0.05, z - TWO.slip)));
  }
  const oc = await d.load(atmStrike(e), side), a = closeAt(oc, d.day, slot); if (a == null) return null;
  if (setup === "BF") {
    const nif = new Map(d.oneMin.map((c) => [candleSlot(c.t), c]));
    const path = oc.flatMap((c): PathMin[] => { const m = candleSlot(c.t), n = nif.get(m); return n && m >= slot && m < "15:15" ? [[m, n.h, n.l, n.c, c.h, c.l, c.c]] : []; });
    return twoSl(side, { entry: e, sl: e - dir * R, target: e + dir * 3 * R, R, opt: a }, path, { cap: true, emg: true })?.pnl ?? null;
  }
  const x = setup === "TH" ? holdTrend(side, e, e - dir * R, d.oneMin, d.b5, slot, hm(mins(slot) + 1)) : simulateHold(side, e, { sl: e - dir * R, target: e + dir * 2 * R, R }, d.oneMin, slot, hm(mins(slot) + 1), { hold: 60, trail: false }); if (!x) return null;
  const z = closeAt(oc, d.day, x.exit >= "15:15" ? "15:14" : x.exit); if (z == null) return null;
  const i = a + 0.5, o = Math.max(0.05, z - 0.5);
  return Math.round((o - i) * LOT - legCharges(i * LOT, "BUY").total - legCharges(o * LOT, "SELL").total);
}
