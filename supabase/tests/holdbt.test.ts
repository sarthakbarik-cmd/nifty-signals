import { type Bar, simulateHold, summarise } from "../functions/_shared/holdbt.ts";
import { eq, ok } from "./helpers.ts";

// entry = 249.5 open + 0.5 = 250
const B = (rows: [number, number, number, number][]): Bar[] => rows.map(([o, h, l, c], i) => [`09:${21 + i}`, o, h, l, c]);

Deno.test("Plan A: stop 20% hits → exit at 200 − 0.5", () => {
  const r = simulateHold(B([[249.5, 255, 240, 245], [245, 246, 199, 201], [201, 400, 200, 390]]), { plan: "A", sl: 0.2 })!;
  eq(r.entry, 250);
  eq(r.legs, [{ exit: 199.5, at: "09:22", why: "SL" }]);
  ok(r.pnl < -3280 && r.pnl > -3400, String(r.pnl));
});

Deno.test("Plan A: no stop → 15:14 close; a gap below the stop exits at the open", () => {
  eq(simulateHold(B([[249.5, 260, 240, 255], [255, 330, 250, 320]]), { plan: "A", sl: 0.2 })!.legs, [{ exit: 319.5, at: "09:22", why: "TIME" }]);
  eq(simulateHold(B([[249.5, 255, 240, 245], [180, 190, 170, 175]]), { plan: "A", sl: 0.2 })!.legs[0].exit, 179.5);
});

Deno.test("Plan B: +20% books 1 lot at 300, stop to 252, then steps 300 → 350", () => {
  const r = simulateHold(B([[249.5, 260, 245, 255], [255, 301, 250, 298], [298, 352, 290, 350], [350, 405, 340, 400], [400, 401, 349, 351]]),
    { plan: "B", sl: 0.2, tgt: 0.2 })!;
  // step = 50: after 352 → stop 300; after 405 → stop 350; 349 low → exit at 350 − 0.5
  eq(r.legs, [{ exit: 300, at: "09:22", why: "TARGET" }, { exit: 349.5, at: "09:25", why: "TRAIL" }]);
});

Deno.test("Plan B: stop before target in the same minute; break-even exit after booking", () => {
  eq(simulateHold(B([[249.5, 310, 195, 250]]), { plan: "B", sl: 0.2, tgt: 0.2 })!.legs.map((g) => g.why), ["SL", "SL"]);
  const r = simulateHold(B([[249.5, 301, 245, 290], [290, 295, 251, 252]]), { plan: "B", sl: 0.2, tgt: 0.2 })!;
  eq(r.legs, [{ exit: 300, at: "09:21", why: "TARGET" }, { exit: 251.5, at: "09:22", why: "BE" }]);
});

Deno.test("Plan T: 1 lot, trail only", () => {
  const r = simulateHold(B([[249.5, 301, 245, 290], [290, 360, 280, 355], [355, 356, 299, 300]]), { plan: "T", sl: 0.2, tgt: 0.2 })!;
  eq(r.legs, [{ exit: 299.5, at: "09:23", why: "TRAIL" }]);
});

Deno.test("summary: streaks, drawdown, halves", () => {
  const mk = (date: string, pnl: number) => ({ date, r: { entry: 200, legs: [{ exit: 0, at: "", why: "TIME" as const }], pnl, mae: 0 } });
  const s = summarise("x", [mk("2026-01-01", 1000), mk("2026-02-01", -500), mk("2026-03-01", -700), mk("2026-07-01", 2000)], "2026-06-01");
  eq([s.days, s.won, s.total, s.max_loss_streak, s.max_drawdown, s.h1, s.h2, s.best, s.worst], [4, 2, 1800, 2, 1200, -200, 2000, 2000, -700]);
});

Deno.test("Plan X: no stop, +50 target, deepest dip before it recorded", () => {
  const r = simulateHold(B([[249.5, 255, 150, 160], [160, 301, 158, 300]]), { plan: "X", sl: 0, pts: 50 })!;
  eq(r.legs, [{ exit: 300, at: "09:22", why: "TARGET" }]);
  eq(r.mae, 100);
  const t = simulateHold(B([[249.5, 260, 120, 130], [130, 140, 110, 115]]), { plan: "X", sl: 0, pts: 50 })!;
  eq([t.legs[0].why, t.legs[0].exit, t.mae], ["TIME", 114.5, 140]);
});

Deno.test("Plan X with a ₹ stop: stop first when both touch in one minute", () => {
  const r = simulateHold(B([[99.5, 104, 97, 103], [103, 111, 95, 110]]), { plan: "X", sl: 0, pts: 10, stopPts: 5 })!;
  eq([r.legs[0].why, r.legs[0].exit, r.amb], ["SL", 94.5, true]);
  const w = simulateHold(B([[99.5, 104, 97, 103], [103, 111, 102, 110]]), { plan: "X", sl: 0, pts: 10, stopPts: 5 })!;
  eq([w.legs[0].why, w.legs[0].exit, w.amb], ["TARGET", 110, undefined]);
});
