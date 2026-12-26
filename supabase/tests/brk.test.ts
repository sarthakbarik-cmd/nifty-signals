import { assertEquals } from "jsr:@std/assert@1";
import { BRK_VARIANTS, brkAt, brkPlan } from "../functions/_shared/brk.ts";
// Real Nifty candles from the owner's marked charts (o, h, l, c), 15-min, starting at `from`.
const mk = (day: string, from: number, px: number[][]) => px.map(([o, h, l, c], i) => { const m = from + 15 * i; return { t: `${day}T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00+05:30`, o, h, l, c }; });
const ind = (n: number, e20: number, e50: number, atr: number, dir: number) => ({ e20: Array(n).fill(e20), e50: Array(n).fill(e50), atr: Array(n).fill(atr), dir: Array(n).fill(dir) });
Deno.test("A: 15 Sep 14:00 breaks S1 + PDL after a green candle; filter passes", () => {
  const c = mk("2026-09-15", 810, [[23281.5, 23285, 23251.8, 23263.2], [23263.3, 23276, 23262, 23272.3], [23272.8, 23277.5, 23229.2, 23230.2]]);
  const [s, ...rest] = brkAt(c, 2, ind(3, 23318, 23362, 35, -1), [{ name: "S1", v: 23270.3 }, { name: "PDL", v: 23231.4 }]);
  assertEquals([rest.length, s.setup, s.side, s.entrySlot, s.stop, s.filter], [0, "A", "PE", "14:15", 23282.5, true]);
  assertEquals(s.crossed.slice(0, 2), ["S1", "PDL"]);
});
Deno.test("A: 23 Nov 09:45 breaks the first candle's low; filter blocks it (EMA20 above EMA50)", () => {
  const c = mk("2026-11-23", 555, [[25929.2, 25992.6, 25668.8, 25675.2], [25674.9, 25733.7, 25567.3, 25690.8], [25693.2, 25701.9, 25632.7, 25642.2]]);
  const [s] = brkAt(c, 2, ind(3, 25681, 25564, 69, -1), [{ name: "TC", v: 25726 }]);
  assertEquals([s.setup, s.crossed, s.filter, s.entrySlot], ["A", ["FIRST-L"], false, "10:00"]);
});
Deno.test("B: 20 Nov 11:45 closes above the 6-candle range; no A because there is no red candle before it", () => {
  const c = mk("2026-11-20", 600, [[25527.2, 25542.2, 25497.2, 25514], [25517.4, 25541.8, 25476.8, 25526.6], [25529.7, 25552, 25506.3, 25551], [25554.7, 25572.3, 25540, 25546],
    [25549.1, 25556.2, 25517.8, 25525.4], [25528.7, 25557.7, 25526, 25541.7], [25544.6, 25572.9, 25538, 25569.3], [25572.9, 25625.3, 25552.8, 25617.9]]);
  const r = brkAt(c, 7, ind(8, 25494, 25409, 49, 1), [{ name: "R1", v: 25600 }]);
  assertEquals(r.map((x) => [x.setup, x.side, x.entrySlot, x.stop]), [["B", "CE", "12:00", 25547.8]]);
  assertEquals(brkAt(c, 7, ind(8, 25494, 25409, 30, 1), []).length, 0); // range too wide for a quiet market
});
Deno.test("weak body, wrong EMA side and late entries give nothing; plan is 1:3", () => {
  const c = mk("2026-09-15", 810, [[100, 101, 99, 99.5], [99.5, 101, 99, 100.5], [100.4, 101, 97, 99]]);
  assertEquals(brkAt(c, 2, ind(3, 105, 106, 2, -1), [{ name: "X", v: 100 }]).length, 0);
  const d = mk("2026-09-15", 855, [[100, 101, 99, 100.5], [100.4, 100.5, 97, 97.2]]);
  assertEquals(brkAt(d, 1, ind(2, 105, 106, 2, -1), [{ name: "X", v: 100 }]).length, 0);
  assertEquals(brkPlan("PE", 100, 110), { sl: 110, target: 70, R: 10 }); assertEquals(brkPlan("CE", 100, 101), null);
  assertEquals(BRK_VARIANTS.map((v) => v.name), ["A_T3", "A_TR", "AF_T3", "AF_TR", "B_T3", "B_TR", "BF_T3", "BF_TR"]);
});
