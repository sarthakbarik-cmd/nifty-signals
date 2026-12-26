import { assertEquals } from "jsr:@std/assert@1";
import { brkResult, brkSignal } from "../functions/_shared/brklive.ts";
import { paperSection, setupLine } from "../functions/_shared/report.ts";
const D = "2026-12-28", hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const k = (day: string, m: number, o: number, h: number, l: number, c: number) => ({ t: `${day}T${hm(m)}:00+05:30`, o, h, l, c });
// eight rising days, then a quiet morning and a strong candle at 11:00 that closes above the range
const warm = Array.from({ length: 8 }, (_, d) => Array.from({ length: 25 }, (_, i) => { const p = 25000 + (d * 25 + i) * 6; return k(`2026-12-${10 + d}`, 555 + 15 * i, p, p + 18, p - 12, p + 6); })).flat();
const flat = Array.from({ length: 7 }, (_, i) => k(D, 555 + 15 * i, 26200, 26210, 26190, 26202));
const day15 = (o = 26200, c = 26240) => [...flat, k(D, 660, o, 26242, 26198, c), ...Array.from({ length: 17 }, (_, i) => k(D, 675 + 15 * i, 26240, 26250, 26230, 26241))];
const min = (f: (m: number) => number) => Array.from({ length: 375 }, (_, i) => { const p = f(555 + i); return k(D, 555 + i, p, p + 1, p - 1, p); });
Deno.test("live range breakout: first filtered B, entry at the next candle's open, ATM strike, 1:3", () => {
  const g = brkSignal([...warm, ...day15()], min(() => 26240), D);
  if (typeof g === "string") throw new Error(g);
  assertEquals([g.s.side, g.s.b_time, g.s.entrySlot, g.entry, g.sl, g.R, g.target, g.strike], ["CE", "11:00", "11:15", 26240, 26193, 47, 26381, 26250]);
  assertEquals(brkSignal([...warm, ...day15(26230, 26240)], min(() => 26240), D), "no range breakout"); // small body
  assertEquals(brkSignal([...warm, ...day15()], min(() => 26190), D), "CE breakout 11:00: opened beyond its stop");
});
Deno.test("live range breakout: option cap closes the trade while Nifty's stop is untouched; no prices → NO_PRICE", () => {
  const one = min(() => 26240), g = brkSignal([...warm, ...day15()], one, D); if (typeof g === "string") throw new Error(g);
  const r = brkResult(D, g, min((m) => (m < 700 ? 150 : 116)), one, "2026-12-29", "K");
  assertEquals([r.status, r.exit_time, r.entry_premium, r.exit_premium], ["CAP", "11:40", 151, 115]);
  assertEquals([(r.pnl_rs ?? 0) < -2300, (r.details!.nifty_stop_only as any).status], [true, "TIME"]);
  assertEquals(brkResult(D, g, [], one, "2026-12-29", "K").status, "NO_PRICE");
});
Deno.test("summary line beside Trend Rider", () => {
  const line = (today: any, month: any[], name = "Range breakout") => setupLine({ name, today, month });
  const t = { date: D, status: "CAP", side: "CE", entry_time: "11:15", exit_time: "11:40", pnl_rs: -2408 }, w = { ...t, status: "TARGET", pnl_rs: 3133 };
  assertEquals(line(t, [w, t, { date: D, status: "NO_TRADE", pnl_rs: null }]), "Range breakout: today CE 11:15→11:40 −₹2,408 (₹2,000 option stop) · month +₹725 (2 trades, 50% won)");
  assertEquals(line({ date: D, status: "NO_TRADE", pnl_rs: null }, []), "Range breakout: today no setup · month +₹0 (0 trades)");
  assertEquals(line(null, []).includes("not worked out"), true);
  assertEquals(paperSection([], [], [], [], null, [{ name: "Range breakout", today: t, month: [t] }, { name: "DD Nifty", today: null, month: [] }]).split("\n").slice(2, 4).map((x) => x.split(":")[0]), ["Range breakout", "DD Nifty"]);
  assertEquals(line({ ...w, status: "FLIP" }, [w], "DD Nifty"), "DD Nifty: today CE 11:15→11:40 +₹3,133 (Supertrend exit) · month +₹3,133 (1 trade, 100% won)");
});
