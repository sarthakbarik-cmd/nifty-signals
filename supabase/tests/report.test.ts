import { dayReport, firstVsRest, monthReport, paperSection, practiceSection, realSection } from "../functions/_shared/report.ts";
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
  ok(txt.includes("1️⃣ REAL") && txt.includes("2️⃣ SIGNALS (paper)") && txt.includes("3️⃣ PRACTICE DESK") && txt.includes("Real: no trades today."));
});

Deno.test("monthly report: totals, best/worst, give-back, trade number, hours, rules, invest", () => {
  const days = [
    { date: "2026-12-01", pnl: 5350, peak: 5350, trades: 2, lock_reason: "TARGET", alerts: ["TARGET"] },
    { date: "2026-12-02", pnl: -2000, peak: 400, trades: 3, lock_reason: "LOSS", alerts: ["STOP:NSE_FO|1", "LOSS"] },
    { date: "2026-12-03", pnl: 3100, peak: 4400, trades: 3, lock_reason: "FLOOR", alerts: ["TARGET", "FLOOR"] },
  ];
  const t = (date: string, seq: number, h: string, pnl: number) => ({ date, seq, entry_at: `${date} ${h}:10:00`, pnl, status: "CLOSED" });
  const trades = [t("2026-12-01", 1, "09", 3000), t("2026-12-01", 2, "10", 2350), t("2026-12-02", 1, "09", 400), t("2026-12-02", 2, "11", -1000),
    t("2026-12-02", 3, "13", -1400), t("2026-12-03", 1, "09", 2500), t("2026-12-03", 2, "10", 1900), t("2026-12-03", 3, "14", -1300)];
  const txt = monthReport("2026-12", days, trades, [], [{ status: "TARGET", pnl_rs: 640 }], { target: 15000, floor: 5000, lock: null, capital: 50000 });
  ok(txt.startsWith("🗓️ MONTH REPORT · December 2026"));
  ok(txt.includes("Month +₹6,450 (13% of ₹50,000) · target +₹15,000"));
  ok(txt.includes("Days traded 3 · 2 green / 1 red (67%)"));
  ok(txt.includes("Best day 01 Dec +₹5,350 · worst 02 Dec −₹2,000"));
  ok(txt.includes("Month's best close +₹6,450 · ended +₹6,450"));
  ok(txt.includes("Given back inside days (best of day → close): ₹3,700"));
  ok(txt.includes("By trade number: #1 +₹5,900 (3/3 won) · #2 +₹3,250 (2/3 won) · #3+ −₹2,700 (0/2 won)"));
  ok(txt.includes("Best hour 09:00 +₹5,900 · weakest 13:00 −₹1,400"));
  ok(txt.includes("Rules that stepped in: loss cap 1 day(s) · profit floor 1 day(s) · per-trade stop ×1"));
  ok(txt.includes("Trend Rider +₹640 · 1 trade · 100% won"));
  ok(txt.includes("Invest 50% ≈ ₹3,200"));
});

Deno.test("signal desk line: today's alerts with results and the month's record", async () => {
  const { signalLine } = await import("../functions/_shared/report.ts");
  const a = { kind: "PDH breakout", dir: "LONG", time: "10:15", status: "HIT", pts: 30, opt_pnl: 1240 };
  const b = { kind: "Tweezer bottom", dir: "LONG", time: "12:30", status: "MISS", pts: -20, opt_pnl: -760, practice_only: true };
  eq(signalLine([a, b], [a, b, { ...a, time: "11:00" }]),
    "Signal Desk: today PDH breakout ↑ 10:15 HIT +30 pts (option +₹1,240); Tweezer bottom ↑ 12:30 MISS -20 pts (option −₹760) · practice · month 3 alerts, 67% hit, +40 pts, option +₹1,720");
  eq(signalLine([], []), "Signal Desk: no alert today · month 0 alerts");
});

Deno.test("signal desk line: why no signal", async () => {
  const { signalLine } = await import("../functions/_shared/report.ts");
  eq(signalLine([], [], { morning: null, blocked: [{ time: "12:15", kind: "Bullish engulfing", dir: "LONG", why: "no 09:20 bias" }] }),
    "Signal Desk: no alert today · month 0 alerts\n  09:20 bias none · 1 setup blocked: Bullish engulfing ↑ 12:15 (no 09:20 bias)");
  eq(signalLine([], [], { morning: "DOWN", blocked: [] }), "Signal Desk: no alert today · month 0 alerts\n  09:20 bias ↓ · no setup formed");
  const a = { kind: "PDH breakout", dir: "LONG", time: "10:15", status: "HIT", pts: 30, opt_pnl: null };
  eq(signalLine([a], [a], { morning: "UP", blocked: [] }), signalLine([a], [a]));
});
