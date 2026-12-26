import { assertEquals } from "jsr:@std/assert@1";
import { dipBuy, dipExit, lateSide, rsi2, simulateSplit } from "../functions/_shared/ideas.ts";
const mk = (from: number, px: [number, number, number, number][]) => px.map(([o, h, l, c], i) => { const m = from + i; return { t: `2026-03-03T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00+05:30`, o, h, l, c }; });
const plan = { sl: 80, target: 140, R: 20 }; // CE trigger 100
Deno.test("split: +1R books lot 1, lot 2 comes back to cost", () => {
  const r = simulateSplit("CE", 100, plan, mk(600, [[99, 101, 98, 100], [100, 121, 100, 118], [118, 119, 99, 100]]), "10:00", "10:15", 60)!;
  assertEquals(r.legs.map((l) => [l.status, l.exit, l.price]), [["TARGET", "10:01", 120], ["COST", "10:02", 100]]);
});
Deno.test("split: stop before +1R closes both lots; time exit closes lot 2 at minute 60", () => {
  const a = simulateSplit("CE", 100, plan, mk(600, [[99, 101, 98, 100], [100, 101, 79, 80]]), "10:00", "10:15", 60)!;
  assertEquals(a.legs.map((l) => l.status), ["SL", "SL"]);
  const flat: [number, number, number, number][] = Array.from({ length: 80 }, () => [125, 126, 124, 125]);
  const b = simulateSplit("CE", 100, plan, mk(600, [[99, 101, 98, 100], [100, 121, 100, 118], ...flat]), "10:00", "10:15", 60)!;
  assertEquals([b.legs[1].status, b.legs[1].exit], ["TIME", "11:00"]);
});
Deno.test("lateSide: needs 60 mornings and a move above 0.75 SD", () => {
  const p = Array.from({ length: 60 }, (_, i) => (i % 2 ? 0.002 : -0.002));
  assertEquals(lateSide(p.slice(1), 0.01), null); assertEquals(lateSide(p, 0.001), null);
  assertEquals(lateSide(p, 0.003), "CE"); assertEquals(lateSide(p, -0.003), "PE");
});
Deno.test("dip: oversold above the 200-day average; exit above the 5-day average or after 5 sessions", () => {
  const up = Array.from({ length: 220 }, (_, i) => 100 + i);
  assertEquals(dipBuy(up), false); const d = [...up, 315, 310, 305];
  assertEquals(rsi2(d)! < 10, true); assertEquals(dipBuy(d), true);
  assertEquals(dipExit([...d, 300], 1), false); assertEquals(dipExit([...d, 300], 5), true); assertEquals(dipExit([...d, 330], 1), true);
});
