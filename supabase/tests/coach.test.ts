import { coachBlock, excursion, nudges, payoff, strength, tradeFlags } from "../functions/_shared/coach.ts";
import { eq, ok } from "./helpers.ts";

const T = (seq: number, entry: string, exit: string, pnl: number, qty = 65, extra = {}) =>
  ({ date: "2026-12-18", seq, side: "LONG", qty, entry_at: `2026-12-18 ${entry}`, exit_at: `2026-12-18 ${exit}`, entry_price: 100, pnl, status: "CLOSED", ...extra });

Deno.test("payoff: 6 Dec baseline numbers", () => {
  const p = payoff([500, 600, 650, 550, -900, -924, -912, -912]);
  eq([p.n, p.wins, Math.round(p.avgWin!), Math.round(p.avgLoss!), Math.round(p.ratio! * 100) / 100, Math.round(p.breakEvenPct!)], [8, 4, 575, -912, 0.63, 61]);
  eq([strength(9), strength(10), strength(30)], ["weak", "moderate", "strong"]);
});

Deno.test("excursion: best / worst open P&L between entry and exit minutes", () => {
  const c = [{ t: "2026-12-18T09:15:00+05:30", o: 100, h: 130, l: 90, c: 100 }, { t: "2026-12-18T09:16:00+05:30", o: 100, h: 112, l: 95, c: 110 },
    { t: "2026-12-18T09:17:00+05:30", o: 110, h: 118, l: 104, c: 105 }, { t: "2026-12-18T09:18:00+05:30", o: 105, h: 140, l: 60, c: 100 }];
  eq(excursion(T(1, "09:16:02", "09:17:40", 325), c), { mfe: 18 * 65, mae: 0 });
  eq(excursion(T(1, "09:15:30", "09:17:40", 325), c), { mfe: 18 * 65, mae: -5 * 65 });
  eq(excursion(T(1, "09:16:02", "09:16:40", 325), c), null); // inside one minute
  eq(excursion(T(1, "09:16:02", "09:17:40", 325), null), null);
});

Deno.test("flags: quick after a loss, bigger size, cut winner, green to red", () => {
  const f = tradeFlags([T(1, "09:16:02", "09:20:00", -650), T(2, "09:25:00", "09:40:00", 300, 195, { mfe_rs: 1500 }), T(3, "10:30:00", "10:45:00", -400, 65, { mfe_rs: 700 })]);
  eq(f.get(1), []);
  eq(f.get(2), ["QUICK_AFTER_LOSS", "BIGGER_SIZE", "CUT_WINNER"]);
  eq(f.get(3), ["GREEN_TO_RED"]);
});

Deno.test("coach block: today's flags, month payoff, pattern totals with labels", () => {
  const today = [T(1, "09:16:02", "09:20:00", -650, 65, { flags: [], mfe_rs: 100, mae_rs: -700 }), T(2, "09:25:00", "09:40:00", 300, 195, { flags: ["QUICK_AFTER_LOSS", "BIGGER_SIZE", "CUT_WINNER"], mfe_rs: 1500, mae_rs: -200 })];
  const lines = coachBlock(today, today, [4100, -865]);
  const txt = lines.join("\n");
  for (const s of ["🧭 COACH", "Trade 1 (09:16): best +₹100 · worst −₹700 · closed −₹650", "Trade 2 (09:25): taken within 10 min of a loss · more lots than the trade before · showed +₹1,500, closed +₹300",
    "Month: 2 trades · won 50%", "Within 10 min of a loss: 1 trades, +₹300 (weak)", "By trade of the day: #1 0/1 −₹650 · #2 1/1 +₹300", "Practice month: 2 trades"])
    ok(txt.includes(s), `missing: ${s}\n${txt}`);
  ok(coachBlock([], []).includes("No real trades today."));
});

Deno.test("nudges: once per trade — losing close, quick re-entry", () => {
  const a = nudges([T(1, "09:16:02", "09:20:00", -650)], { closed: [], opened: [] });
  eq(a.messages, ["🧭 Trade 1 closed at −₹650. Wait 15 minutes before the next one."]);
  const b = nudges([T(1, "09:16:02", "09:20:00", -650), { ...T(2, "09:24:00", "", 0), exit_at: null, pnl: null, status: "OPEN" }], a.state);
  eq(b.messages, ["🧭 Trade 2 opened within 10 minutes of a loss. This is the pattern that cost the most this month."]);
  eq(nudges([T(1, "09:16:02", "09:20:00", -650)], b.state).messages, []);
});
