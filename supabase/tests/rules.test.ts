import { fmtRule, nextMonthStart, splitChanges } from "../functions/_shared/rules.ts";
import { eq, ok } from "./helpers.ts";

const CUR = { guard_loss: 2000, guard_trade_stop: 1000, guard_max_trades: 3, guard_target: 1500, guard_floor_pct: 0.7, guard_month_target: 15000, guard_capital: 50000 };

Deno.test("tightening applies now, loosening waits for next month", () => {
  const s = splitChanges(CUR, { guard_loss: 1500, guard_max_trades: 4, guard_floor_pct: 0.8, guard_target: 2000 });
  eq(s.now, { guard_loss: 1500, guard_floor_pct: 0.8 });
  eq(s.later, { guard_max_trades: 4, guard_target: 2000 });
  eq(s.errors, []);
});

Deno.test("capital always waits; unchanged value cancels a pending change", () => {
  const s = splitChanges(CUR, { guard_capital: 40000, guard_max_trades: 3 });
  eq(s.later, { guard_capital: 40000 });
  ok(s.cancel.includes("guard_max_trades"));
});

Deno.test("bounds, unknown keys and stop bigger than the cap are refused", () => {
  const s = splitChanges(CUR, { guard_loss: 100, foo: 1, guard_max_trades: "x" });
  eq(s.errors.length, 3);
  eq(splitChanges(CUR, { guard_loss: 800 }).errors, ["Per-trade stop can't be bigger than the daily loss cap"]);
  eq(splitChanges(CUR, { guard_loss: 800, guard_trade_stop: 500 }).errors, []);
});

Deno.test("helpers", () => {
  eq(nextMonthStart("2026-12-02"), "2027-01-01");
  eq(nextMonthStart("2026-01-31"), "2026-02-01");
  eq(fmtRule("guard_floor_pct", 0.75), "75%");
  eq(fmtRule("guard_loss", 1500), "₹1,500");
});
