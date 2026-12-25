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

Deno.test("STL: Supertrend flip → stop at the nearest day level ≥ 10 pts away, plus a 5-pt buffer", () => {
  // previous day 89–110 (close 100) → P ≈ 100, R1 ≈ 110; today: slow dip (flip down at 93.4) then a rise
  const prevPath = [...Array.from({ length: 150 }, (_, k) => 90 + (k % 20)), ...flat(225, 100)];
  const prev = mkDay("2026-01-05", prevPath);
  const todayPath = [...Array.from({ length: 60 }, (_, k) => 100 - k * 0.15), ...Array.from({ length: 315 }, (_, k) => 91 + k * 0.6)];
  const day = mkDay("2026-01-06", todayPath);
  const stBars = [prev, day].flatMap((d) => bars5(d).map((b) => ({ ...b, d: d.date })));
  const r = dayPlans("STL", { prev, day, b5: bars5(day), st: { bars: stBars, dir: supertrend(stBars) } });
  assert(r.length >= 1);
  const p = r[0].plan;
  assertEquals(p.side, "PE");
  assert(Math.abs(p.stop! - 115) < 1); // R1 ≈ 110 is the first level ≥ 10 pts above 93.4 → +5
  assertEquals(p.target, null);
  const t = dayPlans("STLT", { prev, day, b5: bars5(day), st: { bars: stBars, dir: supertrend(stBars) } });
  assert(t[0].plan.target != null && t[0].plan.target < 83.5); // next level ≥ 10 pts below the entry
});

Deno.test("R920P: breakout above the first 5-min candle, retest, bullish engulfing → CE with 2R target", () => {
  const bar = (i: number, o: number, h: number, l: number, c: number) => ({ i, o, h, l, c });
  const bars = [
    ...[0, 1, 2, 3, 4].map((i) => bar(i, 100, 110, 95, 105)),                         // first candle: H 110, L 95
    ...[5, 6, 7, 8, 9].map((i) => bar(i, 110, 125, 109, 120)),                        // 5-min close 120 > H (breakout)
    ...[10, 11, 12, 13, 14].map((i) => bar(i, 120, 121, 112, i === 14 ? 113 : 118)), // red, dips to 112 (≤ H+5 retest)
    ...[15, 16, 17, 18, 19].map((i) => bar(i, 113, 124, 112, i === 19 ? 122 : 116)), // green 113→122 engulfs 120→113
    ...Array.from({ length: 360 }, (_, k) => bar(20 + k, 122 + k, 123 + k, 121 + k, 122 + k)),
  ];
  const day = { date: "2026-01-06", bars };
  const r = dayPlans("R920P", { prev: null, day, b5: bars5(day) });
  assertEquals(r.length, 1);
  assertEquals(r[0].plan.side, "CE");
  assertEquals(r[0].plan.stop, 110);          // min(112, 112) − 2
  assertEquals(r[0].plan.target, 122 + 2 * 12);
  assertEquals(r[0].exit.reason, "TARGET");
});

Deno.test("R920PR3: same setup with a 3R target", () => {
  const bar = (i: number, o: number, h: number, l: number, c: number) => ({ i, o, h, l, c });
  const bars = [
    ...[0, 1, 2, 3, 4].map((i) => bar(i, 100, 110, 95, 105)),
    ...[5, 6, 7, 8, 9].map((i) => bar(i, 110, 125, 109, 120)),
    ...[10, 11, 12, 13, 14].map((i) => bar(i, 120, 121, 112, i === 14 ? 113 : 118)),
    ...[15, 16, 17, 18, 19].map((i) => bar(i, 113, 124, 112, i === 19 ? 122 : 116)),
    ...Array.from({ length: 360 }, (_, k) => bar(20 + k, 122 + k, 123 + k, 121 + k, 122 + k)),
  ];
  const day = { date: "2026-01-06", bars };
  const r = dayPlans("R920PR3", { prev: null, day, b5: bars5(day) });
  assertEquals(r[0].plan.target, 122 + 3 * 12);
});

// ---- DHAN3 (owner 25 Dec 2026) ----
import { adx as adxF, fisher as fisherF } from "../functions/_shared/popbt.ts";
Deno.test("fisher rises in an uptrend, adx is high in a steady trend", () => {
  const b = Array.from({ length: 60 }, (_, k) => ({ i: k * 5 + 4, o: 100 + k, h: 101 + k, l: 99 + k, c: 100.5 + k }));
  const f = fisherF(b), a = adxF(b);
  assertEquals(f[59] > 1, true);
  assertEquals(a[59] > 50, true);
});
Deno.test("DHAN3: entry on the next candle's break, stop = lower low of signal and previous candle; no break → no trade", () => {
  const date = "2026-03-02";
  // 5-min bars for the day (i = last minute of each bar); minute bars flat at each bar's close except the breaks
  const N = 40, bars = Array.from({ length: N }, (_, k) => ({ i: k * 5 + 4, o: 100, h: 102, l: 98, c: 100, d: date }));
  const dir = bars.map(() => 1), line = bars.map((_, k) => 90 + k * 0.5); // never flat
  const fish = bars.map(() => 0), ax = bars.map((_, k) => k);             // ADX rising
  // signal at bar 6 (i=34, 09:49): fisher cross up near zero; bar 5 makes fish[6]>fish[5]<=fish[4]
  [0, 0.6, 0.5, 0.4, 0.3, 0.2, 0.35].forEach((v, k) => (fish[k] = v)); bars[5].l = 97; // 4-candle dip, then cross up
  // second signal at bar 20 with no break in bar 21
  [0.6, 0.5, 0.4, 0.3, 0.2, 0.35].forEach((v, k) => (fish[15 + k] = v));
  const minutes: { i: number; o: number; h: number; l: number; c: number }[] = [];
  for (let m = 0; m < 375; m++) minutes.push({ i: m, o: 100, h: 101, l: 99, c: 100 });
  minutes[37].h = 103; // breaks bar 6's high (102) during bar 7 (minutes 35–39)
  dir[30] = -1; // flip at bar 30 (i=154) → exit
  const day = { date, bars: minutes };
  const res = dayPlans("DHAN3", { prev: null, day, b5: [], st: { bars, dir, line, fish, adx: ax } });
  assertEquals(res.length, 1);
  assertEquals(res[0].plan.side, "CE");
  assertEquals(entryMinute(res[0].plan), 38);
  assertEquals(res[0].plan.spot, 102);
  assertEquals(res[0].plan.stop, 97);
  assertEquals(res[0].exit.reason, "FLIP");
  assertEquals(res[0].exit.exitI, 154);
});

// ---- MC (owner 25 Dec 2026) ----
import { mcIndicators, mcPlans, type VBar } from "../functions/_shared/popbt.ts";
Deno.test("MC: VWAP resets each day; a fall then a strong rise gives a fresh CE after 09:45 with stop below entry", () => {
  const mk = (d: string, px: (i: number) => number) => Array.from({ length: 125 }, (_, k) => {
    const i = k * 3 + 2, p = px(k); return { i, o: p, h: p + 3, l: p - 3, c: p, v: 1000, d } as VBar;
  });
  const fb = [...mk("2026-03-02", (k) => 23000 - k), ...mk("2026-03-03", (k) => 22875 - k),
    ...mk("2026-03-04", (k) => (k < 25 ? 22750 - 2 * k : 22700 + 8 * (k - 25)))];
  const ind = mcIndicators(fb);
  assertEquals(Math.abs(ind.vwap[125] - fb[125].c) < 0.01, true); // first bar of day 2: VWAP = its typical price
  const f1 = Array.from({ length: 375 }, (_, i) => { const k = Math.floor(i / 3), p = k < 25 ? 22750 - 2 * k : 22700 + 8 * (k - 25); return { i, o: p, h: p + 3, l: p - 3, c: p }; });
  const day = { date: "2026-03-04", bars: f1.map((b) => ({ ...b, c: b.c - 100 })) }; // spot ≈ futures − 100
  const res = mcPlans("MC", day, f1, fb, ind);
  assertEquals(res.length >= 1, true);
  assertEquals(res[0].plan.side, "CE");
  assertEquals(res[0].plan.sigI >= 30, true);
  assertEquals((res[0].plan.stop ?? 1e9) < fb.find((b) => b.d === "2026-03-04" && b.i === res[0].plan.sigI)!.c, true);
});

// ---- SMC (owner 25 Dec 2026) ----
type B5 = { i: number; o: number; h: number; l: number; c: number; d: string };
function smcDay(today: (k: number) => { o: number; h: number; l: number; c: number }, flat = 105) {
  const prev: B5[] = Array.from({ length: 75 }, (_, k) => ({ i: k * 5 + 4, o: flat, h: flat, l: flat, c: flat, d: "2026-03-02" }));
  const cur: B5[] = Array.from({ length: 75 }, (_, k) => ({ i: k * 5 + 4, ...today(k), d: "2026-03-03" }));
  const minutes = cur.flatMap((b) => Array.from({ length: 5 }, (_, m) => ({ i: b.i - 4 + m, o: b.c, h: b.c, l: b.c, c: b.c })));
  return { prev: { date: "2026-03-02", bars: [] }, day: { date: "2026-03-03", bars: minutes }, b5: [], st: { bars: [...prev, ...cur], dir: [] as number[] } };
}
const f = (p: number) => ({ o: p, h: p, l: p, c: p });
Deno.test("SMC2 CRT: an hour sweeps the previous hour's high and closes back inside → PE, stop above the wick, 2R", () => {
  const ctx = smcDay((k) => (k === 2 ? { ...f(105), h: 110 } : k === 3 ? { ...f(105), l: 100 } : k === 15 ? { ...f(105), h: 115 } : f(105)));
  const res = dayPlans("SMC2", ctx as never);
  assertEquals(res.length, 1);
  assertEquals([res[0].plan.side, res[0].plan.sigI, res[0].plan.stop, res[0].plan.target], ["PE", 119, 117, 81]);
});
Deno.test("SMC4 liquidity sweep: 15m swing high swept and closed back below → PE at that 15m close", () => {
  const ctx = smcDay((k) => (k >= 12 && k <= 14 ? { ...f(105), h: 112 } : k === 30 ? { o: 105, h: 114, l: 105, c: 110 } : k === 31 ? f(109) : k === 32 ? { o: 109, h: 109, l: 108, c: 108 } : f(105)));
  const res = dayPlans("SMC4", ctx as never);
  assertEquals(res.length, 1);
  assertEquals([res[0].plan.side, res[0].plan.sigI, res[0].plan.stop], ["PE", 164, 116]);
});
Deno.test("SMC1 FVG: 1H gap ≥ 10 pts, later 15m dips into it and closes bullish → CE, stop 5 below the gap", () => {
  const ctx = smcDay((k) => {
    if (k < 12) return k === 0 ? { ...f(102), h: 105 } : k === 1 ? { ...f(102), l: 100 } : f(102);
    if (k < 24) { const c = 105 + (k - 11) * 25 / 12, o = 105 + (k - 12) * 25 / 12; return { o, h: c, l: o, c }; }
    if (k < 36) return k === 24 ? { ...f(125), l: 120 } : k === 25 ? { ...f(125), h: 130 } : f(125);
    return k === 36 ? { o: 118, h: 119, l: 115, c: 119 } : f(119);
  }, 100);
  const res = dayPlans("SMC1", ctx as never);
  assertEquals(res.length, 1);
  assertEquals([res[0].plan.side, res[0].plan.spot, res[0].plan.stop, res[0].plan.target], ["CE", 119, 100, 157]);
});

// ---- owner's ideas (25 Dec 2026) ----
import { ownerPlans } from "../functions/_shared/popbt.ts";
const flatDay = (date: string, px: (i: number) => number) => ({ date, bars: Array.from({ length: 375 }, (_, i) => { const p = px(i); return { i, o: p, h: p + 2, l: p - 2, c: p }; }) });
Deno.test("OW3/OW4: gap up → PE at 09:16, gap down → CE; small gap → nothing", () => {
  const prev = flatDay("2026-03-02", () => 25000);
  const up = flatDay("2026-03-03", () => 25080), dn = flatDay("2026-03-03", () => 24920), small = flatDay("2026-03-03", () => 25030);
  const r = ownerPlans("OW3", up, prev, bars5(up));
  assertEquals(r.length, 1); assertEquals(r[0].plan.side, "PE"); assertEquals(entryMinute(r[0].plan), 1);
  assertEquals(ownerPlans("OW4", dn, prev, bars5(dn))[0].plan.side, "CE");
  assertEquals(ownerPlans("OW3", small, prev, bars5(small)).length, 0);
});
Deno.test("OW1A/OW1B: break below PDL → PE; close back above → CE with target PDH", () => {
  const prev = flatDay("2026-03-02", (i) => 25000 + (i % 2 ? 50 : -50)); // PDH ≈ 25052, PDL ≈ 24948
  const day = flatDay("2026-03-03", (i) => (i < 30 ? 24990 : i < 60 ? 24930 : 24980));
  const a = ownerPlans("OW1A", day, prev, bars5(day)), b = ownerPlans("OW1B", day, prev, bars5(day));
  assertEquals(a[0].plan.side, "PE"); assertEquals(a[0].plan.sigI, 34);
  assertEquals(b[0].plan.side, "CE"); assertEquals(b[0].plan.sigI, 64); assertEquals(b[0].plan.target, 25052);
});
Deno.test("OW6: no-trade-zone day touching PDL → CE at the next minute, target = pivot", () => {
  const prev = flatDay("2026-03-02", (i) => 25000 + (i % 2 ? 50 : -50));
  const day = flatDay("2026-03-03", (i) => (i < 100 ? 24990 : 24950)); // 09:20 price inside the CPR (24,967–25,000); touches PDL at i=100
  const r = ownerPlans("OW6", day, prev, bars5(day));
  assertEquals(r[0].plan.side, "CE"); assertEquals(entryMinute(r[0].plan), 101); assertEquals(r[0].plan.target != null, true);
});
