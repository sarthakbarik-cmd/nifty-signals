import { countTrades, floorFor, type UpDay, upstoxDecide } from "../functions/_shared/protect.ts";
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

Deno.test("Upstox: equity positions count in P&L but are never exited; locked day does nothing", () => {
  const d = day();
  const s = upstoxDecide(d, [{ instrument_token: "NSE_EQ|INE1", quantity: 10, pnl: -2200 }]);
  eq([s.actions, s.lockNow], [[], true]);
  d.mode = "LOCKED";
  eq(upstoxDecide(d, [P("1", 65, -5000)]).actions, []);
  ok(true);
});
