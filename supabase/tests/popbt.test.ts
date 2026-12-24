import { assert, assertEquals } from "jsr:@std/assert@1";
import { bars5, type Day, dayPlans, entryMinute, exitFixed, exitMinute, hhmm, supertrend } from "../functions/_shared/popbt.ts";

/** A day from a price path: one value per minute (o = previous close, h/l = ±1 around the move). */
function mkDay(date: string, path: number[]): Day {
  return { date, bars: path.map((c, i) => { const o = i ? path[i - 1] : c; return { i, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c }; }) };
}
const flat = (n: number, v: number) => Array.from({ length: n }, () => v);

Deno.test("hhmm and fill minutes", () => {
  assertEquals(hhmm(0), "09:15");
  assertEquals(hhmm(360), "15:15");
  assertEquals(entryMinute({ strat: "X", date: "d", side: "CE", sigI: 19, spot: 1, stop: 0, target: 2 }), 21);
  assertEquals(exitMinute({ exitI: 50, mode: "touch", reason: "STOP", spot: 1 }), 51);
  assertEquals(exitMinute({ exitI: 50, mode: "close", reason: "FLIP", spot: 1 }), 52);
});

Deno.test("bars5 rolls 1-min into 5-min bars", () => {
  const b = bars5(mkDay("2026-01-05", [100, 101, 102, 103, 104, 105, 106]));
  assertEquals(b.length, 2);
  assertEquals(b[0].i, 4);
  assertEquals(b[0].c, 104);
  assertEquals(b[0].h, 105);
});

Deno.test("ORB15: breakout above the range → CE, stop at range low, target 2R; hits target", () => {
  // range 100±1 for 15 min, then climbs 2 pts a minute
  const path = [...flat(15, 100), ...Array.from({ length: 360 }, (_, k) => 100 + 2 * (k + 1))];
  const r = dayPlans("ORB15", { prev: null, day: mkDay("2026-01-05", path), b5: bars5(mkDay("2026-01-05", path)) });
  assertEquals(r.length, 1);
  assertEquals(r[0].plan.side, "CE");
  assertEquals(r[0].plan.stop, 99);
  assertEquals(r[0].exit.reason, "TARGET");
});

Deno.test("exitFixed: stop and target in the same minute counts as the stop", () => {
  const day: Day = { date: "d", bars: [{ i: 10, o: 100, h: 120, l: 80, c: 100 }] };
  const x = exitFixed(day, { strat: "X", date: "d", side: "CE", sigI: 8, spot: 100, stop: 90, target: 110 }, 10);
  assertEquals(x.reason, "STOP");
  assertEquals(x.spot, 90);
});

Deno.test("supertrend flips down on a sharp fall and back up on a sharp rise", () => {
  const up = Array.from({ length: 30 }, (_, k) => 100 + k), down = Array.from({ length: 30 }, (_, k) => 129 - 3 * k);
  const rise = Array.from({ length: 30 }, (_, k) => 42 + 4 * k);
  const b = [...up, ...down, ...rise].map((c, i) => ({ i, o: c, h: c + 1, l: c - 1, c }));
  const d = supertrend(b);
  assert(d.slice(35, 60).includes(-1));
  assertEquals(d[d.length - 1], 1);
});
