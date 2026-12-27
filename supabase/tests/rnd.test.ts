import { assertEquals } from "jsr:@std/assert@1";
import { drawMinutes, rng, trade } from "../functions/_shared/rnd.ts";
import { net } from "../functions/_shared/twosl.ts";
const D = "2026-12-22", hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const c = (f: (m: number) => number) => Array.from({ length: 375 }, (_, i) => { const p = f(555 + i); return { t: `${D}T${hm(555 + i)}:00+05:30`, o: p, h: p, l: p, c: p }; });
// Nifty rises 1 pt a minute from 25000; a CE gains 0.5 a minute, a PE loses 0.5. Supertrend up until 12:00, then down.
const day = { day: D, oneMin: c((m) => 25000 + (m - 555) / 10), b5: Array.from({ length: 75 }, (_, i) => ({ end: 560 + i * 5, dir: 560 + i * 5 < 720 ? 1 : -1 })),
  load: (s: number, side: string) => Promise.resolve(s % 50 ? [] : c((m) => 250 + (side === "CE" ? 1 : -1) * ((m - 555) * 0.05))) };
Deno.test("random minutes: inside each window, different, repeatable", () => {
  for (const [s, a, b] of [["TR", "09:30", "14:44"], ["BF", "11:00", "14:15"], ["DD", "09:20", "14:30"]] as const) {
    const x = drawMinutes(s, rng("a" + s)); assertEquals(new Set(x).size, 8); assertEquals(x.every((m) => m >= a && m <= b), true); assertEquals(x, drawMinutes(s, rng("a" + s)));
    if (s === "DD") assertEquals(x.every((m) => +m.slice(3) % 5 === 0), true);
  }
});
Deno.test("DD: both sides leave when the Supertrend turns, else 15:15", async () => {
  const at = (m: number, s: 1 | -1) => 250 + s * (m - 555) * 0.05, r = (a: number, z: number, s: 1 | -1) => Math.round(net(at(a, s) + 1, at(z, s) - 1));
  assertEquals(await trade("DD", day, "10:00", "CE", 0), r(600, 720, 1)); assertEquals(await trade("DD", day, "10:00", "PE", 0), r(600, 720, -1)); assertEquals(await trade("DD", day, "13:00", "CE", 0), r(780, 914, 1));
});
Deno.test("TR: 2R target, SL on the other side, 60-minute limit; BF: trailing after 1R", async () => {
  const p = (a: number, z: number, s: 1 | -1) => (250 + s * (z - 555) * 0.05) - (250 + s * (a - 555) * 0.05) - 1;
  const near = (x: number | null, pts: number) => assertEquals(Math.abs((x ?? 0) - pts * 65) < 110 && (x ?? 0) < pts * 65, true);
  near(await trade("TR", day, "10:00", "CE", 2), p(600, 640, 1)); near(await trade("TR", day, "10:00", "PE", 2), p(600, 620, -1)); near(await trade("TR", day, "10:00", "CE", 50), p(600, 660, 1));
  near(await trade("BF", day, "11:00", "CE", 5), p(660, 810, 1) - 1);
});
