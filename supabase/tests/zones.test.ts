// @ts-nocheck — plain JS module shared with the dashboard
import { nearestZones, swings, testDay, zones } from "../../docs/zones.js";
import { eq, ok } from "./helpers.ts";

// a day that dips to ~100 twice (support) and tops near ~140 twice (resistance)
const P = [[120, 110], [118, 104], [112, 100], [116, 106], [125, 112], [138, 120], [141, 128], [134, 122], [126, 108], [112, 101],
  [118, 103], [130, 112], [139, 125], [133, 124], [128, 118]].map(([h, l]) => ({ h, l, c: (h + l) / 2 }));

Deno.test("swing points and zones", () => {
  const s = swings(P);
  ok(s.some((x) => x.kind === "low" && x.price === 100) && s.some((x) => x.kind === "low" && x.price === 101));
  ok(s.some((x) => x.kind === "high" && x.price === 141));
  const z = zones(s);
  ok(z.some((x) => x.touches >= 2 && Math.abs(x.price - 100.5) < 0.01));
  ok(z.some((x) => x.touches >= 2 && x.price > 138));
});

Deno.test("nearest zone each side of the price", () => {
  const n = nearestZones(P, 125);
  eq(Math.round(n.support.price), 101); // 100 and 101 → 100.5
  ok(n.resistance.price > 138);
  eq(nearestZones(P.slice(0, 5), 110).support, null); // too early: nothing confirmed twice
});

Deno.test("backtest marks bounce / break on later tests", () => {
  const r = testDay(P);
  ok(Array.isArray(r));
  for (const x of r) ok(["BOUNCE", "BREAK", "NONE"].includes(x.result));
});
