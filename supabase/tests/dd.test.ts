import { assertAlmostEquals, assertEquals } from "jsr:@std/assert@1";
import { bars5m, boll, ddDay, ddOk, hm, rsi, strikeNear } from "../functions/_shared/dd.ts";
const D = "2026-12-21", k = (m: number, o: number, h: number, l: number, c: number) => ({ t: `${D}T${hm(m)}:00+05:30`, o, h, l, c });
Deno.test("5-min candles, RSI (Wilder's own example) and Bollinger bands", () => {
  const b = bars5m([k(554, 9, 9, 9, 9), k(555, 1, 5, 1, 2), k(559, 2, 3, 0, 3), k(560, 3, 4, 3, 4), k(930, 9, 9, 9, 9)]);
  assertEquals(b.map((x) => [x.t.slice(11, 16), x.o, x.h, x.l, x.c]), [["09:15", 1, 5, 0, 3], ["09:20", 3, 4, 3, 4]]);
  const v = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.00];
  const r = rsi(v); assertEquals(r[13], null); assertAlmostEquals(r[14]!, 70.46, 0.1); assertAlmostEquals(r[15]!, 66.25, 0.1);
  const x = boll([1, 2, 3, 4, 5], 5, 2)[4]!; assertAlmostEquals(x.up, 3 + 2 * Math.SQRT2, 1e-9); assertAlmostEquals(x.lo, 3 - 2 * Math.SQRT2, 1e-9);
});
const b = Array.from({ length: 75 }, (_, i) => k(555 + 5 * i, 100, 101, 99, 100)), one = Array.from({ length: 375 }, (_, i) => k(555 + i, 100 + i, 101 + i, 99 + i, 100.5 + i));
const ind = (dir: number[], r = 75) => ({ dir, line: dir.map((d) => 100 - 20 * d), rsi: dir.map((d) => (d === 1 ? r : 100 - r)), bb: dir.map(() => ({ up: 99, lo: 101 })) });
Deno.test("each step needs its own condition, puts mirrored", () => {
  const up = ind(b.map(() => 1)), dn = ind(b.map(() => -1)), lv = { R1: 99, S1: 101 };
  assertEquals([1, 2, 3, 4].map((s) => ddOk(b, 5, up, lv, s as 1)), [true, true, true, true]);
  assertEquals([1, 2, 3, 4].map((s) => ddOk(b, 5, dn, lv, s as 1)), [true, true, true, true]);
  assertEquals([ddOk(b, 5, ind(b.map(() => 1), 70), lv, 2), ddOk(b, 5, up, { R1: 100, S1: 0 }, 3), ddOk(b, 5, { ...up, bb: b.map(() => ({ up: 100, lo: 0 })) }, lv, 4)], [false, false, false]);
});
Deno.test("enters the minute after the signal, leaves the minute after the Supertrend turns, then may take the other side; last one ends 15:15", () => {
  const dir = b.map((_, i) => (i < 10 ? 1 : -1)), t = ddDay(b, b.map((_, i) => i), ind(dir), { R1: 99, S1: 101 }, one, 4);
  assertEquals(t.map((x) => [x.side, x.b_time, x.entry_time, x.exit_time, x.status, x.pts]), [["CE", "09:15", "09:20", "10:10", "FLIP", 50], ["PE", "10:05", "10:10", "15:15", "TIME", -304.5]]);
  assertEquals(t[0].dist, 25);
  const late = b.map((_, i) => (i < 63 ? 1 : -1)); // turns on the 14:30 candle, closing 14:35: no new entry
  assertEquals(ddDay(b, b.map((_, i) => i), ind(late), { R1: 99, S1: 101 }, one, 4).length, 1);
});
Deno.test("strike with a premium nearest 1%", async () => {
  const p = (s: number) => Promise.resolve(s === 24900 ? null : 120 + (25000 - s) * 0.6);
  assertEquals([await strikeNear(25000, "CE", 250, p), await strikeNear(25000, "CE", 100, p), await strikeNear(25000, "CE", 121, p)], [24800, 25050, 25000]);
});
Deno.test("paper: first trade only, 1% strike priced before entry, 1 pt slippage each way, no rupee stop", async () => {
  const { ddResult } = await import("../functions/_shared/ddlive.ts"), { net } = await import("../functions/_shared/twosl.ts");
  const t = { side: "CE" as const, b_time: "10:00", entry_time: "10:05", exit_time: "15:15", status: "TIME" as const, entry: 25010, exit: 25100, pts: 90, line: 24930, dist: 80 };
  const oc = (base: number) => Array.from({ length: 375 }, (_, i) => { const p = i > 100 && i < 200 ? base - 100 : base + (i >= 50 ? 10 : 0); return k(555 + i, p, p, p, p); }); // −₹6,500 in between
  const load = (s: number) => Promise.resolve({ key: `K${s}`, candles: s > 25000 ? [] : oc(120 + (25000 - s) * 0.6) });
  const r = await ddResult(D, t, "2026-12-29", load);
  assertEquals([r.status, r.strike, r.option_key, r.entry_premium, r.exit_premium, r.pnl_rs, r.nifty_sl], ["TIME", 24800, "K24800", 251, 249, Math.round(net(251, 249)), 24930]);
  assertEquals((await ddResult(D, t, "2026-12-29", () => Promise.resolve({ key: "", candles: [] }))).status, "NO_PRICE");
});
