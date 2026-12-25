import { assertEquals } from "jsr:@std/assert@1";
import { type L2Cfg, simulateL2, type SimTrade } from "../functions/_shared/l2sim.ts";

const T = (h: number, m: number) => `2026-12-08T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+05:30`;
function day(niftyPath: (k: number) => number, optPath: (k: number) => number): SimTrade {
  const nifty = [], opt = [];
  for (let k = 0; k < 360; k++) {
    const h = 9 + Math.floor((15 + k) / 60), m = (15 + k) % 60, n = niftyPath(k), o = optPath(k);
    nifty.push({ t: T(h, m), o: n, h: n + 1, l: n - 1, c: n }); opt.push({ t: T(h, m), o, h: o + 0.5, l: o - 0.5, c: o });
  }
  return { date: "2026-12-08", side: "CE", entryHHMM: "09:20", entry: 100, opt, nifty,
    levels: { p: 25000, bc: 24990, tc: 25010, r1: 25050, r2: 25100, s1: 24950, s2: 24900, pdh: 25150, pdl: 24850 } };
}
const base: L2Cfg = { name: "L2", lots: 2, lot: 65, levelStop: true, buffer: 5, gap: 10, capRs: 2000, ctc: "level", ctcPts: 15,
  partial: true, trail: "levels", thetaMin: null, oiLevels: false, slip: 0.5, endHHMM: "15:14" };

Deno.test("L2: trend day books lot 1 at the next level and trails lot 2", () => {
  // entry spot 25020 (k=5); rises 1 pt/min → R1 25050 at k≈35, R2 25100 at k≈85, PDH 25150 at k≈135, then holds
  const tr = day((k) => 25015 + Math.min(k, 140), (k) => 98 + 0.5 * Math.min(k, 140));
  const r = simulateL2(tr, base)!;
  assertEquals(r.ctc, true);
  assertEquals(r.legs[0].why, "CTC");
  assertEquals(r.legs[1].why, "TIME");
  assertEquals(r.rs > 0, true);
});
Deno.test("L2: falling day exits both lots at the level stop (S... below entry) before the ₹ cap", () => {
  // entry spot 25020; level behind = P 25000? gap 10 → 25010 (tc) qualifies → stop 25005
  const tr = day((k) => 25020 - Math.max(0, k - 5), (k) => 100 - 0.5 * Math.max(0, k - 5));
  const r = simulateL2(tr, base)!;
  assertEquals(r.stop, 25005);
  assertEquals(r.legs.every((l) => l.why === "LEVEL"), true);
  assertEquals(r.ctc, false);
});
Deno.test("L2: cap only (no level stop) exits at entry − cap/(2×65)", () => {
  const tr = day((k) => 25020 - k, (k) => 100 - 0.5 * k);
  const r = simulateL2(tr, { ...base, levelStop: false })!;
  assertEquals(r.legs.every((l) => l.why === "CAP"), true);
  assertEquals(Math.abs(r.legs[0].exit - (100 - 2000 / 130 - 0.5)) < 0.6, true);
});
Deno.test("L2: after cost-to-cost a reversal exits lot 2 at cost", () => {
  const tr = day((k) => (k < 40 ? 25015 + k : 25055 - 2 * (k - 40)), (k) => (k < 40 ? 98 + 0.5 * k : 118 - (k - 40)));
  const r = simulateL2(tr, base)!;
  assertEquals(r.legs[0].why, "CTC");
  assertEquals(r.legs[1].why, "COST");
});
