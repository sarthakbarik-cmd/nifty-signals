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

Deno.test("real charges: 3 lots NIFTY PE 195 × 198.30, round trip at the same price", async () => {
  const { legCharges, tradeCharges, tradePnl } = await import("../functions/_shared/practice.ts");
  const buy = legCharges(195 * 198.3, "BUY"), sell = legCharges(195 * 198.3, "SELL");
  eq(buy.total, 41.02); // ₹20 + exch 13.74 + SEBI 0.04 + stamp 1.16 + GST 6.08 (sell leg ₹97.86: STT 0.15% = ₹58)
  eq(sell.stt, 58.0);
  const t = { qty: 195, entry_price: 198.3, buy_charges: buy.total };
  eq(tradeCharges(t, 198.3), Math.round((buy.total + sell.total) * 100) / 100);
  eq(tradePnl(t, 208.3), Math.round(1950 - buy.total - legCharges(195 * 208.3, "SELL").total));
  eq(tradeCharges({ qty: 195, entry_price: 198.3, buy_charges: null }, 198.3), 60); // old trades: flat ₹60
});

Deno.test("guard watcher: only index options count (owner 11 Dec 2026)", () => {
  const day = { date: "2026-12-11", alerts: [] as string[] };
  const s = guardStep(day, [{ instrument_token: "MCX_FO|585921", quantity: 2, pnl: -6000 }, { instrument_token: "NSE_FO|1", quantity: 0, pnl: -200 }], { loss_limit: 2000, target: 1500 });
  if (s.pnl !== -200 || s.alerts.length || s.lockNow) throw new Error(JSON.stringify(s));
});
