import { guardStep, practiceAccount, practiceGate, practiceTick, type PTrade, trailSl } from "../functions/_shared/practice.ts";
import { eq, ok } from "./helpers.ts";

const T = (o: Partial<PTrade> = {}): PTrade => ({ date: "2026-12-01", status: "OPEN", qty: 65, entry_price: 100, sl_price: 90, target_price: 120,
  sl_pts: 10, tgt_pts: 20, trail: false, high_water: 100, ...o });

Deno.test("practice account: ₹50k + closed P&L since capital_from, minus premium in open trades", () => {
  const trades = [T({ status: "SL", pnl_rs: -710 }), T({ status: "TARGET", pnl_rs: 1240 }), T(), T({ date: "2026-11-30", status: "SL", pnl_rs: -5000 })];
  eq(practiceAccount(trades), { balance: 50530, in_use: 6500, available: 44030 });
});

Deno.test("practice gate: no trade-count / loss / cooldown limits — only the paper balance", () => {
  const many = Array.from({ length: 8 }, () => T({ status: "SL", pnl_rs: -1000, exit_at: "2026-12-01T05:00:00Z" }));
  eq(practiceGate(many, 6500), null); // 8 losing trades today, −₹8,000: still allowed
  ok(String(practiceGate([], 50000)).startsWith("not enough paper balance")); // ₹50,000 premium + ₹60 > ₹50,000
});

Deno.test("trailing: +10 → entry, +15 → +5, then 10 behind the high; nothing to trail without an SL", () => {
  const t = T({ trail: true });
  eq([trailSl(t, 105), trailSl(t, 110), trailSl(t, 115), trailSl(t, 118)], [90, 100, 105, 108]);
  eq(trailSl(T(), 118), 90); // trail off
  eq(trailSl(T({ trail: true, sl_pts: 0, sl_price: 0 }), 150), 0);
});

Deno.test("practice tick: SL, target, trailing exit; optional SL / target; no ₹ cap", () => {
  eq(practiceTick(T(), 89).exit!.status, "SL");
  eq(practiceTick(T(), 121).exit!.status, "TARGET");
  eq(practiceTick(T({ qty: 650, target_price: 200, tgt_pts: 100 }), 150).exit, null); // +₹32,500 open: no cap
  eq(practiceTick(T({ sl_pts: 0, sl_price: 0, tgt_pts: 0, target_price: 0 }), 40).exit, null); // no SL, no target
  const t = T({ trail: true, high_water: 118, sl_price: 108 });
  const x = practiceTick(t, 107);
  eq([x.exit!.status, x.exit!.price, x.exit!.pnl], ["TRAIL", 106.5, Math.round(6.5 * 65 - 60)]);
  eq(practiceTick(T(), 105).exit, null);
});

Deno.test("backup watcher: alerts once, locks at the loss cap only when flat; target only alerts", () => {
  const day = { date: "2026-11-30", alerts: [] as string[] };
  const cfg = { loss_limit: 3000, target: 1500 };
  let s = guardStep(day, [{ instrument_token: "NSE_FO|1", quantity: 65, pnl: -1600 }], cfg);
  eq([s.pnl, s.alerts, s.lockNow], [-1600, ["L50"], false]);
  s = guardStep(day, [{ instrument_token: "NSE_FO|1", quantity: 65, pnl: -3050 }], cfg);
  eq([s.alerts, s.lockNow, s.openFo], [["L80", "LOSS"], false, 1]);
  s = guardStep(day, [{ instrument_token: "NSE_FO|1", quantity: 0, pnl: -3100 }], cfg);
  eq([s.alerts, s.lockNow], [[], true]);
  const win = { date: "2026-11-30", alerts: [] as string[] };
  eq(guardStep(win, [{ instrument_token: "BSE_FO|9", quantity: 0, pnl: 1550 }], cfg).lockNow, false); // target only alerts (no profit cap)
});
