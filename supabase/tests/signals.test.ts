import { biasOf, capPerDay, inNoTrade, patternsAt, scanSignals, type Signal, trackIndex } from "../functions/_shared/signals.ts";
import { computeLevels } from "../functions/_shared/levels.ts";
import { eq, ok } from "./helpers.ts";

const B = (o: number, h: number, l: number, c: number) => ({ t: "2026-12-02T10:00:00+05:30", o, h, l, c });

Deno.test("patterns: hammer, shooting star, engulfing, piercing, dark cloud, stars, tweezers", () => {
  const names = (bars: ReturnType<typeof B>[]) => patternsAt(bars, bars.length - 1).map((p) => p.name);
  eq(names([B(100, 101, 80, 99)]).includes("Hammer"), false); // upper wick 1 > body/3 → not a hammer
  eq(names([B(100, 100.2, 80, 99)]).includes("Hammer"), true);
  eq(names([B(100, 120, 99.8, 101)]).includes("Shooting star"), true);
  eq(names([B(110, 111, 99, 100), B(99, 115, 98, 112)]).includes("Bullish engulfing"), true);
  eq(names([B(100, 112, 99, 110), B(111, 112, 96, 98)]).includes("Bearish engulfing"), true);
  eq(names([B(120, 121, 100, 101), B(98, 115, 97, 112)]).includes("Piercing line"), true);
  eq(names([B(100, 121, 99, 120), B(123, 124, 105, 108)]).includes("Dark cloud cover"), true);
  eq(names([B(120, 121, 99, 100), B(100, 103, 97, 101), B(101, 116, 100, 115)]).includes("Morning star"), true);
  eq(names([B(100, 121, 99, 120), B(120, 123, 117, 119), B(119, 120, 104, 105)]).includes("Evening star"), true);
  eq(names([B(110, 111, 100, 102), B(102, 112, 101.5, 109)]).includes("Tweezer bottom"), true);
  eq(names([B(100, 2 + 1.5, 0, 0)]), []); // tiny range: nothing
});

Deno.test("bias and no-trade zone", () => {
  const lv = computeLevels({ h: 26000, l: 25800, c: 25900 }, 20); // P 25,900, BC 25,900, TC 25,900
  eq([biasOf(25950, 2, 1, lv), biasOf(25850, 1, 2, lv), biasOf(25950, 1, 2, lv)], ["UP", "DOWN", null]);
  eq([inNoTrade(25915, lv), inNoTrade(25930, lv)], [true, false]);
});

Deno.test("tracking: +30 before −20, stop first in the same minute, else 15:15", () => {
  const m = (hhmm: string, h: number, l: number, c: number) => ({ t: `2026-12-02T${hhmm}:00+05:30`, o: c, h, l, c });
  const s: Signal = { setup: "ORB", kind: "ORB breakout", dir: "LONG", date: "2026-12-02", time: "10:00", close: 26000, level: "OR high", level_price: 25990, invalid: 25970 };
  eq(trackIndex([m("09:59", 26100, 25900, 26000), m("10:00", 26010, 25995, 26005), m("10:05", 26031, 26000, 26025)], s), { status: "HIT", pts: 30, exit_time: "10:05" });
  eq(trackIndex([m("10:01", 26035, 25979, 26000)], s).status, "MISS");
  eq(trackIndex([m("10:01", 26010, 25990, 26000), m("15:14", 26012, 26000, 26008)], s), { status: "TIME", pts: 8, exit_time: "15:15" });
});

Deno.test("cap: at most 5 a day, earliest first", () => {
  const s = (time: string, date = "2026-12-02") => ({ setup: "ORB", kind: "x", dir: "LONG", date, time, close: 1, level: "", level_price: 1, invalid: 0 } as Signal);
  const r = capPerDay([s("11:00"), s("09:45"), s("10:00"), s("12:00"), s("13:00"), s("14:00"), s("10:00", "2026-12-03")]);
  eq(r.map((x) => x.date + " " + x.time), ["2026-12-02 09:45", "2026-12-02 10:00", "2026-12-02 11:00", "2026-12-02 12:00", "2026-12-02 13:00", "2026-12-03 10:00"]);
});

Deno.test("scan: an ORB breakout with up bias fires once; no signal inside the no-trade zone", () => {
  // day 1 (levels source) flat 25,800–25,900; day 2 trends up from 25,950
  const c1: { t: string; o: number; h: number; l: number; c: number }[] = [];
  const at = (d: string, mins: number) => { const h = Math.floor(mins / 60), mm = mins % 60; return `${d}T${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+05:30`; };
  for (let m = 555; m < 930; m++) { const p = 25850 + 50 * Math.sin(m / 30); c1.push({ t: at("2026-12-01", m), o: p, h: p + 2, l: p - 2, c: p }); }
  for (let m = 555; m < 930; m++) {
    const p = m < 570 ? 25960 + (m - 555) * 3 : 26005 + (m - 570) * 0.6; // opening range ~25,959–26,003 (44 pts), then steady rise
    c1.push({ t: at("2026-12-02", m), o: p, h: p + 1, l: p - 1, c: p });
  }
  const sigs = scanSignals(c1, new Set(["2026-12-02"]));
  const orb = sigs.filter((s) => s.setup === "ORB");
  eq(orb.length, 1);
  eq([orb[0].dir, orb[0].kind], ["LONG", "ORB breakout"]);
  ok(sigs.every((s) => s.time >= "09:45" && s.time <= "14:45"));
});

Deno.test("morning bias at 09:20: above CPR up, below down, inside CPR / near PDC none", async () => {
  const { morningBias } = await import("../functions/_shared/signals.ts");
  const lv = computeLevels({ h: 26100, l: 25900, c: 25950 }, 20); // P 25,983, CPR ~25,967–26,000
  const day = (p: number) => [{ t: "2026-12-02T09:15:00+05:30", o: 1, h: 1, l: 1, c: 1 }, { t: "2026-12-02T09:20:00+05:30", o: p, h: p, l: p, c: p }];
  eq([morningBias(day(26050), lv).bias, morningBias(day(25900), lv).bias, morningBias(day(25980), lv).bias, morningBias(day(25960), lv).bias], ["UP", "DOWN", null, null]);
});

Deno.test("live filter: PDH/PDL + candle only, 10:00–13:45 closes, with the 09:20 bias", async () => {
  const { liveFilter, alertText } = await import("../functions/_shared/signals.ts");
  const S = (setup: string, dir: string, time: string) => ({ setup, kind: "PDH breakout", dir, date: "2026-12-02", time, close: 26010, level: "PDH", level_price: 26000, invalid: 25980 }) as Signal;
  const sigs = [S("PDHL", "LONG", "10:00"), S("ORB", "LONG", "10:15"), S("CANDLE", "LONG", "09:45"), S("CANDLE", "SHORT", "11:00"), S("PDHL", "LONG", "13:45"), S("PDHL", "LONG", "14:00")];
  eq(liveFilter(sigs, "UP").map((s) => `${s.setup} ${s.time}`), ["PDHL 10:00", "PDHL 13:45"]);
  eq(liveFilter(sigs, null), []);
  eq(liveFilter(sigs, "DOWN").map((s) => `${s.setup} ${s.dir}`), ["CANDLE SHORT"]);
  const t = alertText(sigs[0], { strike: 26000, type: "CE", ltp: 98.5, practice: true });
  ok(t.startsWith("🟢 NIFTY ↑ PDH BREAKOUT · 26,000 CE ≈ ₹98.5 · 10:00 · PRACTICE\n"), t);
  ok(t.includes("Close 26,010 above PDH 26,000") && t.includes("Invalid below 25,980 · track +30 / −20 pts") && t.includes("Record: backtest 50% of 72"));
  ok(t.endsWith("🔒 Real account locked — practice only"));
});

Deno.test("option tracking: open of the signal minute → close of the exit minute", async () => {
  const { trackOption } = await import("../functions/_shared/signals.ts");
  const m = (hhmm: string, o: number, c: number) => ({ t: `2026-12-02T${hhmm}:00+05:30`, o, h: Math.max(o, c), l: Math.min(o, c), c });
  const s = { setup: "PDHL", kind: "x", dir: "LONG", date: "2026-12-02", time: "10:00", close: 1, level: "", level_price: 1, invalid: 0 } as Signal;
  eq(trackOption([m("09:59", 90, 91), m("10:00", 92, 95), m("10:05", 96, 108), m("10:06", 108, 110)], s, "10:05"), { entry: 92, exit: 108 });
  eq(trackOption([m("10:00", 92, 95), m("15:14", 80, 78), m("15:15", 77, 76)], s, "15:15"), { entry: 92, exit: 78 });
});

Deno.test("why no signal: blocked reasons mirror the live filter", async () => {
  const { blockedWhy, dayNote } = await import("../functions/_shared/signals.ts");
  const s = (o: Record<string, unknown>) => ({ setup: "PDHL", kind: "PDH breakout", dir: "LONG", date: "2026-12-01", time: "12:30", close: 1, level: "PDH", level_price: 1, invalid: 0, ...o }) as any;
  eq(blockedWhy(s({}), "UP"), null);
  eq(blockedWhy(s({}), null), "no 09:20 bias");
  eq(blockedWhy(s({ dir: "SHORT" }), "UP"), "against 09:20 bias ↑");
  eq(blockedWhy(s({ time: "09:45" }), "UP"), "outside 10:00–14:00");
  eq(blockedWhy(s({ setup: "ORB" }), "UP"), "ORB not live");
  const n = dayNote("2026-12-01", [s({}), s({ dir: "SHORT", kind: "Evening star", time: "11:45" }), s({ date: "2026-11-30" })], "UP");
  eq(n, { date: "2026-12-01", morning: "UP", blocked: [{ time: "11:45", kind: "Evening star", dir: "SHORT", why: "against 09:20 bias ↑" }] });
});
