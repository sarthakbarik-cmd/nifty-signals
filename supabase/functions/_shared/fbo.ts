// Research only (owner 30 Dec 2026): failed breakout. Rules fixed in RESEARCH_QUEUE.md before testing. Pure: no I/O, no orders.
import type { Candle } from "./candles.ts";
import { type DdInd, type DdTrade, hm } from "./dd.ts";
import { candleSlot } from "./time.ts";

export interface FboTrade extends DdTrade { break_time: string; fail_time: string }
export interface FboLevels { PDH: number; PDL: number; R1: number; S1: number }
const mins = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3, 5);
/** The day's first failed breakout, or null. `idx` = positions of the day's 5-min candles in `b`; `touch` = trading beyond both levels is enough for the break. */
export function fboDay(b: Candle[], idx: number[], x: Pick<DdInd, "dir" | "line">, lv: FboLevels, oneMin: Candle[], touch = false): FboTrade | null {
  // up = broke above PDH and R1 (reversal: PE); down = broke below PDL and S1 (reversal: CE). s turns both into "beyond far / back inside near".
  const st = [{ s: 1, far: Math.max(lv.PDH, lv.R1), near: Math.min(lv.PDH, lv.R1) }, { s: -1, far: Math.min(lv.PDL, lv.S1), near: Math.max(lv.PDL, lv.S1) }].map((q) => ({ ...q, brk: "", fail: "" }));
  const at = new Map(oneMin.map((c) => [candleSlot(c.t), c])), end = (p: number) => mins(candleSlot(b[idx[p]].t)) + 5;
  let h = -Infinity, l = Infinity;
  for (let p = 0; p < idx.length; p++) {
    const k = b[idx[p]], e = end(p); h = Math.max(h, k.h); l = Math.min(l, k.l);
    if ((e - 555) % 15 === 0) { // a 15-min candle closes
      for (const q of st) {
        const beyond = (k.c - q.far) * q.s > 0, seen = beyond || (touch && ((q.s === 1 ? h : l) - q.far) * q.s > 0);
        if (q.brk && (k.c - q.near) * q.s < 0) q.fail ||= hm(e); else if (beyond) q.fail = "";
        if (!q.brk && seen && e <= 660) q.brk = hm(e);
      }
      h = -Infinity; l = Infinity;
    }
    if (e > 870) return null;
    const d = x.dir[idx[p]], q = st.find((z) => z.fail && d === -z.s), k1 = at.get(hm(e)); if (!q || !k1) continue;
    let z = p + 1; while (z < idx.length && x.dir[idx[z]] === d && end(z) < 915) z++;
    const flip = z < idx.length && x.dir[idx[z]] !== d && end(z) < 915, last = flip ? at.get(hm(end(z))) : at.get("15:14"); if (!last) return null;
    const exit = flip ? last.o : last.c;
    return { side: d === 1 ? "CE" : "PE", break_time: q.brk, fail_time: q.fail, b_time: candleSlot(k.t), entry_time: hm(e), exit_time: flip ? candleSlot(last.t) : "15:15", status: flip ? "FLIP" : "TIME",
      entry: k1.o, exit, pts: (exit - k1.o) * d, line: x.line[idx[p]], dist: (k1.o - x.line[idx[p]]) * d };
  }
  return null;
}
