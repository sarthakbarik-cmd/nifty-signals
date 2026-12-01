import { dayReport, firstVsRest, paperSection, practiceSection, realSection } from "../functions/_shared/report.ts";
import { eq, ok } from "./helpers.ts";

const T = (seq: number, pnl: number | null, at = "2026-12-02 09:30:00") => ({ seq, symbol: "NIFTY 26000 CE", side: "LONG", qty: 130, entry_at: at,
  exit_at: pnl == null ? null : "2026-12-02 09:50:00", entry_price: 100, exit_price: pnl == null ? null : 110, pnl, status: pnl == null ? "OPEN" : "CLOSED" });

Deno.test("first two trades vs the rest", () => {
  eq(firstVsRest([1200, 900, -700, -900]), { first: 2100, rest: -1600, restCount: 2 });
  eq(firstVsRest([500]), { first: 500, rest: 0, restCount: 0 });
});

Deno.test("real section: give-back, trade list, first-two split, rules and month", () => {
  const r = realSection({ pnl: 1500, peak: 3100, trades: 3, cap: 2000, lock_reason: "MAX_TRADES", alerts: ["TARGET", "STOP:NSE_FO|1", "MAX_TRADES"] },
    [T(1, 1600), T(2, 1500), T(3, -1600, "2026-12-02 11:05:00")], { total: 6850, target: 15000, floor: null, lock: null });
  ok(r.text.includes("Day +₹1,500 · best +₹3,100 · gave back ₹1,600 (52%)"));
  ok(r.text.includes("Trades 3 · 2 won / 1 lost · cap −₹2,000"));
  ok(r.text.includes(" #3 11:05 NIFTY 26000 CE long 130 · 100→110 · −₹1,600"));
  ok(r.text.includes("Trades 1–2: +₹3,100 · trades 3+: −₹1,600"));
  ok(r.text.includes("✂️ per-trade stop ×1") && r.text.includes("🔢 3-trade limit") && r.text.includes("🔒 Locked (3 trades done)"));
  ok(r.text.includes("Month +₹6,850 of +₹15,000"));
  eq(r.insights.length, 2);
  eq(realSection(null, [], null).text.includes("No journal"), true);
  const unknown = realSection({ pnl: 5350, peak: 5350, trades: null, cap: null, lock_reason: "TARGET", alerts: ["TARGET"] }, [], null);
  ok(unknown.text.includes("Trades: not recorded") && !unknown.insights.some((i) => i.includes("no trades")));
});

Deno.test("paper + practice sections", () => {
  const p = paperSection([{ status: "TARGET", pnl_rs: 640 }], [{ status: "TARGET", pnl_rs: 640 }, { status: "SL", pnl_rs: -300 }, { status: "PENDING", pnl_rs: null }]);
  ok(p.includes("Trend Rider: today 1 trade +₹640 (TARGET) · month +₹340 (2 trades, 50% won)"));
  ok(paperSection([], []).includes("today no setup"));
  const iso = (h: number, m: number) => new Date(Date.UTC(2026, 11, 2, h - 5, m - 30)).toISOString();
  const pr = practiceSection([
    { status: "TARGET", pnl_rs: 900, entry_at: iso(9, 30), exit_at: iso(9, 40) }, { status: "SL", pnl_rs: 300, entry_at: iso(10, 0), exit_at: iso(10, 20) },
    { status: "SL", pnl_rs: -500, entry_at: iso(11, 0), exit_at: iso(11, 30) }, { status: "MANUAL", pnl_rs: -400, entry_at: iso(13, 0), exit_at: iso(13, 20) },
  ], 50300);
  ok(pr.text.includes("Day +₹300 · 4 trades · 2 won / 2 lost · balance ₹50,300"));
  ok(pr.text.includes("Trades 1–2: +₹1,200 · trades 3+: −₹900"));
  ok(pr.text.includes("Average hold 20 min · 09:30 first entry"));
  eq(pr.insights.length, 2);
});

Deno.test("full report stitches the three parts", () => {
  const txt = dayReport("2026-12-02", { day: { pnl: 0, peak: 0, trades: 0, cap: 2000, lock_reason: null, alerts: [] }, trades: [], month: null },
    { today: [], month: [] }, { rows: [], balance: 50000 });
  ok(txt.startsWith("📊 DAY REPORT · Wed, 02 Dec"));
  ok(txt.includes("1️⃣ REAL") && txt.includes("2️⃣ PAPER") && txt.includes("3️⃣ PRACTICE DESK") && txt.includes("Real: no trades today."));
});
