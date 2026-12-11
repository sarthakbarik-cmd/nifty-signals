import { buildTrades, countTrades, dayCap, floorFor, monthFloor, monthStats, PROTECT_DEFAULTS, type UpDay, upstoxDecide } from "../functions/_shared/protect.ts";
import { eq, ok } from "./helpers.ts";

const day = (): UpDay => ({ date: "2026-12-02", alerts: [], mode: "NORMAL" });
const P = (k: string, q: number, pnl: number, unrealised?: number) => ({ instrument_token: `NSE_FO|${k}`, quantity: q, pnl, unrealised: unrealised ?? (q ? pnl : 0) });

Deno.test("Upstox: nudges at 50/80% of the ₹2,000 cap, then loss cap → exit all until flat → lock", () => {
  const d = day();
  eq(upstoxDecide(d, [P("1", 65, -1000, -900)]).alerts, ["L50"]);
  let s = upstoxDecide(d, [P("1", 65, -2050, -950)]);
  eq([s.alerts, s.actions, s.lockNow, d.mode], [["L80", "LOSS"], [{ type: "EXIT_ALL" }], false, "LOSS_EXIT"]);
  s = upstoxDecide(d, [P("1", 65, -2100, -990)]); // still open: keep exiting, no repeat alert
  eq([s.alerts, s.actions], [[], [{ type: "EXIT_ALL" }]]);
  s = upstoxDecide(d, [P("1", 0, -2120)]);
  eq([s.actions, s.lockNow], [[], true]);
});

Deno.test("Upstox: per-trade stop exits only the losing position at −₹1,000 open loss", () => {
  const d = day();
  let s = upstoxDecide(d, [P("1", 65, 400, 0), P("2", 65, -1000, -1000)]);
  eq([s.actions, s.alerts], [[{ type: "EXIT", keys: ["NSE_FO|2"] }], ["STOP:NSE_FO|2"]]);
  s = upstoxDecide(d, [P("1", 65, 400, 0), P("2", 65, -1050, -1050)]); // still exiting, alert once
  eq([s.actions, s.alerts, s.lockNow], [[{ type: "EXIT", keys: ["NSE_FO|2"] }], [], false]);
  s = upstoxDecide(d, [P("1", 65, 400, 0), P("2", 0, -1050, 0)]);
  eq([s.actions, s.lockNow, d.mode], [[], false, "NORMAL"]); // day carries on
});

Deno.test("Upstox: no profit cap — floor rises to 70% of the day's best; floor hit → exit all → lock", () => {
  const d = day();
  let s = upstoxDecide(d, [P("1", 65, 1550)]);
  eq([s.alerts, s.actions, s.lockNow, d.mode], [["TARGET"], [], false, "TARGET_PROTECT"]);
  s = upstoxDecide(d, [P("1", 0, 1600), P("2", 65, 1700)]); // a new trade after the target is allowed
  eq([s.actions, s.lockNow], [[], false]);
  s = upstoxDecide(d, [P("1", 0, 1600), P("2", 65, 5400)]); // best of day +₹7,000
  eq([d.peak, floorFor(d.peak!)], [7000, 4900]);
  s = upstoxDecide(d, [P("1", 0, 1600), P("2", 65, 3300)]); // +₹4,900 = floor
  eq([s.alerts, s.actions, d.mode], [["FLOOR"], [{ type: "EXIT_ALL" }], "FLOOR_EXIT"]);
  eq(upstoxDecide(d, [P("1", 0, 1600), P("2", 0, 3250)]).lockNow, true);
  eq(floorFor(1500), 1050);
  eq(floorFor(1200), 1000); // never below +₹1,000
});

Deno.test("Upstox: target reached and you close yourself → NOT locked (no profit cap)", () => {
  const d = day();
  upstoxDecide(d, [P("1", 65, 1600)]);
  const s = upstoxDecide(d, [P("1", 0, 1600)]);
  eq([s.actions, s.lockNow, d.mode], [[], false, "TARGET_PROTECT"]);
});

Deno.test("Upstox: max 3 trades — 3rd may run, a 4th is exited, lock once flat", () => {
  const d = day();
  let s = upstoxDecide(d, [P("1", 0, 300), P("2", 0, -200), P("3", 65, 100)], undefined, 3);
  eq([s.alerts, s.actions, s.lockNow, d.maxed], [["MAX_TRADES"], [], false, true]);
  s = upstoxDecide(d, [P("1", 0, 300), P("2", 0, -200), P("3", 65, 150), P("4", 65, -10)], undefined, 4);
  eq([s.actions, s.alerts], [[{ type: "EXIT", keys: ["NSE_FO|4"] }], ["NEW_AFTER_MAX"]]);
  s = upstoxDecide(d, [P("1", 0, 300), P("2", 0, -200), P("3", 0, 160), P("4", 0, -40)]);
  eq([s.actions, s.lockNow], [[], true]);
  const d2 = day(); // count reached while flat → lock straight away
  eq(upstoxDecide(d2, [P("1", 0, 300)], undefined, 3).lockNow, true);
});

Deno.test("trade count: positions opened from flat (adds and partial exits don't count; flips do)", () => {
  const F = (k: string, t: string, q: number, time: string) => ({ instrument_token: `NSE_FO|${k}`, transaction_type: t, quantity: q, time });
  eq(countTrades([
    F("1", "BUY", 65, "09:20"), F("1", "BUY", 65, "09:25"), F("1", "SELL", 65, "09:40"), F("1", "SELL", 65, "09:45"), // 1 trade
    F("2", "BUY", 130, "10:00"), F("2", "SELL", 130, "10:10"), // 2
    F("1", "BUY", 65, "11:00"), F("1", "SELL", 130, "11:20"), // 3 (open) + 4 (flip to short)
    { instrument_token: "NSE_EQ|INE1", transaction_type: "BUY", quantity: 5, time: "12:00" }, // equity ignored
  ]), 4);
});

Deno.test("Upstox: only index options count (owner 11 Dec 2026) — equity / MCX losses never trigger the rules; locked day does nothing", () => {
  const d = day();
  const s = upstoxDecide(d, [{ instrument_token: "NSE_EQ|INE1", quantity: 10, pnl: -2200 }, { instrument_token: "MCX_FO|585921", quantity: 2, pnl: -6000 }, P("1", 65, -300)]);
  eq([s.pnl, s.actions, s.lockNow, s.alerts], [-300, [], false, []]);
  d.mode = "LOCKED";
  eq(upstoxDecide(d, [P("1", 65, -5000)]).actions, []);
  ok(true);
});

Deno.test("good-day rule: after ≥ +₹1,500, today's cap = min(₹2,000, 50% of yesterday), never below ₹500", () => {
  eq([dayCap(null), dayCap(-1800), dayCap(1400), dayCap(1500), dayCap(2400), dayCap(5350), dayCap(14840)], [2000, 2000, 2000, 750, 1200, 2000, 2000]);
  const C = { ...PROTECT_DEFAULTS, good_day: 900 };
  eq([dayCap(1500, C), dayCap(900, C)], [750, 500]);
});

Deno.test("month: running total and best from closed days", () => {
  eq(monthStats([3000, 5000, -2000, 1000]), { mtd: 7000, peak: 8000 });
  eq(monthStats([-500, -700]), { mtd: -1200, peak: 0 });
});

Deno.test("monthly target: at +₹15,000 no new trades, open trade may finish, lock once flat", () => {
  const d: UpDay = { ...day(), mtd: 13000, mpeak: 13000 };
  let s = upstoxDecide(d, [P("1", 65, 2100)]);
  eq([s.alerts.includes("MONTH_TARGET"), d.month_lock, d.maxed, s.actions, s.lockNow], [true, "MONTH_TARGET", true, [], false]);
  s = upstoxDecide(d, [P("1", 65, 2200), P("2", 65, 10)]); // new trade after the month target → exited
  eq(s.actions, [{ type: "EXIT", keys: ["NSE_FO|2"] }]);
  s = upstoxDecide(d, [P("1", 0, 2300), P("2", 0, 0)]);
  eq(s.lockNow, true);
});

Deno.test("monthly floor: starts at a +₹7,000 close; floor = max(₹5,000, 70% of the best close); checked live", () => {
  eq([monthFloor(6900), monthFloor(7000), monthFloor(8000), monthFloor(11000), monthFloor(14000)], [null, 5000, 5600, 7700, 9800]);
  const before: UpDay = { ...day(), mtd: 6500, mpeak: 6500 }; // not active yet: a loss day doesn't lock the month
  upstoxDecide(before, [P("1", 65, -1900, -900)]);
  eq(before.month_lock ?? null, null);
  const d: UpDay = { ...day(), mtd: 8000, mpeak: 11000 }; // best close +₹11,000 → floor +₹7,700
  let s = upstoxDecide(d, [P("1", 65, -250, -250)]); // month 7,750
  eq(d.month_lock ?? null, null);
  s = upstoxDecide(d, [P("1", 65, 4000, 900)]); // an intraday spike to +₹12,000 does NOT raise today's floor
  eq([d.mpeak, d.month_lock ?? null], [11000, null]);
  s = upstoxDecide(d, [P("1", 65, -300, -300)]); // month 7,700 = floor
  eq([d.month_lock, d.mode, s.actions, s.alerts.includes("MONTH_FLOOR")], ["MONTH_FLOOR", "FLOOR_EXIT", [{ type: "EXIT_ALL" }], true]);
  eq(upstoxDecide(d, [P("1", 0, -310)]).lockNow, true);
});

Deno.test("locked: a position that appears after the lock (Kill Switch switched off by hand) is exited", () => {
  const d: UpDay = { ...day(), mode: "LOCKED", allowed: {} };
  const s = upstoxDecide(d, [P("1", 65, -50)]);
  eq([s.actions, s.alerts], [[{ type: "EXIT", keys: ["NSE_FO|1"] }], ["OVERRIDE"]]);
});

Deno.test("journal: fills → round trips with average prices, flips, and an open trade", () => {
  const F = (k: string, t: string, q: number, price: number, time: string) => ({ instrument_token: `NSE_FO|${k}`, transaction_type: t, quantity: q, price, time, symbol: `S${k}` });
  const t = buildTrades([
    F("1", "BUY", 65, 100, "09:20"), F("1", "BUY", 65, 110, "09:25"), F("1", "SELL", 130, 120, "09:40"), // long 130 @105 → @120: +1,950
    F("2", "SELL", 65, 50, "10:00"), F("2", "BUY", 65, 40, "10:10"), // short +650
    F("1", "BUY", 65, 90, "11:00"), F("1", "SELL", 130, 80, "11:20"), // long 65 @90 → 80: −650, then short 65 @80 still open
  ]);
  eq(t.map((x) => [x.seq, x.symbol, x.side, x.qty, x.entry_price, x.exit_price, x.pnl, x.status]), [
    [1, "S1", "LONG", 130, 105, 120, 1950, "CLOSED"],
    [2, "S2", "SHORT", 65, 50, 40, 650, "CLOSED"],
    [3, "S1", "LONG", 65, 90, 80, -650, "CLOSED"],
    [4, "S1", "SHORT", 65, 80, null, null, "OPEN"],
  ]);
});
