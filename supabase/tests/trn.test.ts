import { assertEquals } from "jsr:@std/assert@1";
import { planFor } from "../functions/_shared/backtest.ts";
import { DEFAULTS } from "../functions/_shared/strategy.ts";
import { holdTrend, noLevels } from "../functions/_shared/trn.ts";
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const one = (f: (m: number) => number) => Array.from({ length: 375 }, (_, i) => { const p = f(555 + i); return { t: `2026-12-22T${hm(555 + i)}:00+05:30`, o: p, h: p, l: p, c: p }; });
const b5 = (f: (e: number) => number) => Array.from({ length: 75 }, (_, i) => ({ end: 560 + i * 5, dir: f(560 + i * 5) }));
const rise = one((m) => 100 + (m - 555) * 0.1);
Deno.test("held: out on the Supertrend turn, at 15:15, or at the stop", () => {
  const x = holdTrend("CE", 105, 95, rise, b5((e) => e < 700 ? 1 : -1), "10:00", "10:15")!;
  assertEquals([x.entry, x.exit, x.status, Math.round(x.price * 10) / 10], ["10:05", "11:40", "FLIP", 114.5]);
  assertEquals(holdTrend("CE", 105, 95, rise, b5(() => 1), "10:00", "10:15")!.exit, "15:15");
  assertEquals(holdTrend("PE", 105, 110, rise, b5(() => -1), "10:00", "10:15")!.status, "SL");
  assertEquals(holdTrend("CE", 200, 95, rise, b5(() => 1), "10:00", "10:15"), null);
});
Deno.test("held: a Supertrend already against the trade only counts after it has been on the trade's side", () => {
  assertEquals(holdTrend("CE", 105, 95, rise, b5(() => -1), "10:00", "10:15")!.status, "TIME");
  assertEquals(holdTrend("CE", 105, 95, rise, b5((e) => e >= 660 && e < 720 ? 1 : -1), "10:00", "10:15")!.exit, "12:00");
});
Deno.test("no room rule: the same plan passes, both sides", () => {
  const b = { t: "", o: 100, h: 110, l: 98, c: 109 }, lv = { PDH: 116, R1: 120, R2: 130, TC: 90, BC: 88, PDL: 97, S1: 96, S2: 95, PDC: 90 } as any;
  for (const [side, trg] of [["CE", 115], ["PE", 98]] as const) {
    assertEquals(typeof planFor("B", side, trg, 0, b, 12, lv, DEFAULTS), "string");
    const d = side === "CE" ? 1 : -1; assertEquals(planFor("B", side, trg, 0, b, 12, noLevels(lv), DEFAULTS), { sl: trg - 12 * d, R: 12, target: trg + 24 * d });
  }
});
