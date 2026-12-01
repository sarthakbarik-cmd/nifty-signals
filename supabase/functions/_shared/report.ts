// End-of-day Telegram report (step 2a, owner 1 Dec 2026): 1) real Upstox trades, 2) paper strategies, 3) Practice Desk.
// Pure formatting + analysis; the trader function gathers the rows and sends the text after the 15:40 journal.

export interface RealDay { pnl: number; peak: number; trades: number | null; cap: number | null; lock_reason: string | null; alerts: string[] }
export interface RealTrade { seq: number; symbol: string; side: string; qty: number; entry_at: string; exit_at: string | null; entry_price: number; exit_price: number | null; pnl: number | null; status: string }
export interface PaperSignal { status: string; pnl_rs: number | null; side?: string; date?: string }
export interface PracticeRow { status: string; pnl_rs: number | null; entry_at: string; exit_at: string | null; symbol?: string | null; qty?: number }
export interface MonthInfo { total: number; target: number; floor: number | null; lock: string | null }

const F = (x: number) => Math.abs(Math.round(x)).toLocaleString("en-IN");
export const rs = (x: number) => `${x < 0 ? "−" : "+"}₹${F(x)}`;
const istHm = (iso: string) => { const t = new Date(Date.parse(iso) + 330 * 60_000); return `${String(t.getUTCHours()).padStart(2, "0")}:${String(t.getUTCMinutes()).padStart(2, "0")}`; };
/** "2026-12-02 09:32:10" (Upstox exchange time, IST) or an ISO time → "09:32". */
const hm = (s: string | null | undefined) => !s ? "–" : /[zZ]|[+-]\d\d:\d\d$/.test(s) ? istHm(s) : s.slice(11, 16) || s.slice(0, 5);

/** Split P&L between the first `n` trades and the rest — the owner's pattern: profit early, giving it back later. */
export function firstVsRest(pnls: number[], n = 2) {
  return { first: pnls.slice(0, n).reduce((a, b) => a + b, 0), rest: pnls.slice(n).reduce((a, b) => a + b, 0), restCount: Math.max(0, pnls.length - n) };
}

const RULE_TEXT: Record<string, string> = {
  LOSS: "🛑 daily loss cap", FLOOR: "🔐 profit floor", MAX_TRADES: "🔢 3-trade limit", NEW_AFTER_MAX: "⛔ extra trade closed",
  TARGET: "🎯 profit protection on", MONTH_TARGET: "🏆 month target", MONTH_FLOOR: "📉 month floor", OVERRIDE: "⛔ lock override closed",
  L50: "⚠️ 50% of cap", L80: "⚠️ 80% of cap",
};

export function realSection(day: RealDay | null, trades: RealTrade[], month: MonthInfo | null): { text: string; insights: string[] } {
  const insights: string[] = [];
  if (!day) return { text: "1️⃣ REAL · Upstox\nNo journal for today (no data from Upstox).", insights };
  const lines = ["1️⃣ REAL · Upstox"];
  const gave = Math.max(0, day.peak - day.pnl);
  lines.push(`Day ${rs(day.pnl)}${day.peak > 0 ? ` · best ${rs(day.peak)}${gave > 0 ? ` · gave back ₹${F(gave)} (${Math.round((gave / day.peak) * 100)}%)` : ""}` : ""}`);
  const closed = trades.filter((t) => t.status === "CLOSED" && t.pnl != null);
  const won = closed.filter((t) => (t.pnl ?? 0) > 0).length;
  const n = day.trades ?? (trades.length || null);
  lines.push(`${n == null ? "Trades: not recorded" : `Trades ${n}`}${closed.length ? ` · ${won} won / ${closed.length - won} lost` : ""}${day.cap ? ` · cap −₹${F(day.cap)}` : ""}`);
  for (const t of trades.slice(0, 8)) {
    lines.push(` #${t.seq} ${hm(t.entry_at)} ${t.symbol} ${t.side === "SHORT" ? "short" : "long"} ${t.qty} · ${t.entry_price}→${t.exit_price ?? "open"} · ${t.pnl == null ? "open" : rs(t.pnl)}`);
  }
  if (trades.length > 8) lines.push(` … ${trades.length - 8} more`);
  if (closed.length > 2) {
    const s = firstVsRest(closed.map((t) => t.pnl ?? 0));
    lines.push(`Trades 1–2: ${rs(s.first)} · trades 3+: ${rs(s.rest)}`);
    if (s.first > 0 && s.rest < 0) insights.push(`Real: the first two trades made ${rs(s.first)}, later trades gave back ₹${F(-s.rest)}.`);
  }
  const rules = [...new Set(day.alerts.map((a) => (a.startsWith("STOP:") ? "STOP" : a)))];
  const stops = day.alerts.filter((a) => a.startsWith("STOP:")).length;
  const ruleTxt = rules.map((r) => (r === "STOP" ? `✂️ per-trade stop ×${stops}` : RULE_TEXT[r])).filter(Boolean);
  if (ruleTxt.length) lines.push(`Rules: ${ruleTxt.join(" · ")}`);
  if (day.lock_reason) lines.push(`🔒 Locked (${({ LOSS: "loss cap", FLOOR: "profit floor", MAX_TRADES: "3 trades done", MONTH_TARGET: "month target", MONTH_FLOOR: "month floor", TARGET: "target" } as Record<string, string>)[day.lock_reason] ?? day.lock_reason})`);
  if (month) lines.push(`Month ${rs(month.total)} of +₹${F(month.target)}${month.floor != null ? ` · floor +₹${F(month.floor)}` : ""}${month.lock ? " · 🔒 locked for the month" : ""}`);
  if (day.peak >= 1500 && gave / day.peak >= 0.3) insights.push(`Real: gave back ${Math.round((gave / day.peak) * 100)}% of the day's best.`);
  if (n === 0 || (n == null && day.pnl === 0)) insights.push("Real: no trades today.");
  return { text: lines.join("\n"), insights };
}

export function paperSection(trToday: PaperSignal[], trMonth: PaperSignal[]): string {
  const closed = (r: PaperSignal[]) => r.filter((s) => ["TARGET", "SL", "TIME_EXIT"].includes(s.status) && s.pnl_rs != null);
  const today = closed(trToday), month = closed(trMonth);
  const sum = (r: PaperSignal[]) => r.reduce((a, s) => a + (s.pnl_rs ?? 0), 0);
  const win = month.length ? Math.round((month.filter((s) => (s.pnl_rs ?? 0) > 0).length / month.length) * 100) : 0;
  const todayTxt = today.length ? `${today.length} trade${today.length === 1 ? "" : "s"} ${rs(sum(today))} (${today.map((s) => s.status).join(", ")})`
    : trToday.length ? `${trToday.length} setup${trToday.length === 1 ? "" : "s"}, no trade closed` : "no setup";
  return ["2️⃣ PAPER", `Trend Rider: today ${todayTxt} · month ${rs(sum(month))} (${month.length} trades${month.length ? `, ${win}% won` : ""})`].join("\n");
}

export function practiceSection(rows: PracticeRow[], balance: number | null): { text: string; insights: string[] } {
  const insights: string[] = [];
  const closed = rows.filter((r) => r.status !== "OPEN" && r.pnl_rs != null).sort((a, b) => a.entry_at.localeCompare(b.entry_at));
  if (!rows.length) return { text: `3️⃣ PRACTICE DESK\nNo practice trades today${balance != null ? ` · balance ₹${F(balance)}` : ""}.`, insights };
  const pnl = closed.reduce((a, r) => a + (r.pnl_rs ?? 0), 0), won = closed.filter((r) => (r.pnl_rs ?? 0) > 0).length;
  const holds = closed.filter((r) => r.exit_at).map((r) => (Date.parse(r.exit_at!) - Date.parse(r.entry_at)) / 60_000);
  const lines = ["3️⃣ PRACTICE DESK", `Day ${rs(pnl)} · ${rows.length} trade${rows.length === 1 ? "" : "s"} · ${won} won / ${closed.length - won} lost${balance != null ? ` · balance ₹${F(balance)}` : ""}`];
  if (closed.length > 2) {
    const s = firstVsRest(closed.map((r) => r.pnl_rs ?? 0));
    lines.push(`Trades 1–2: ${rs(s.first)} · trades 3+: ${rs(s.rest)}`);
    if (s.first > 0 && s.rest < 0) insights.push(`Practice: first two trades ${rs(s.first)}, later ones ${rs(s.rest)} — same give-back pattern.`);
  }
  if (holds.length) lines.push(`Average hold ${Math.round(holds.reduce((a, b) => a + b, 0) / holds.length)} min · ${hm(closed[0].entry_at)} first entry`);
  if (closed.length > 3) insights.push(`Practice: ${closed.length} trades today — the real account would have stopped at 3.`);
  return { text: lines.join("\n"), insights };
}

export function dayReport(date: string, real: { day: RealDay | null; trades: RealTrade[]; month: MonthInfo | null },
  paper: { today: PaperSignal[]; month: PaperSignal[] }, practice: { rows: PracticeRow[]; balance: number | null }): string {
  const d = new Date(date + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
  const r = realSection(real.day, real.trades, real.month), p = practiceSection(practice.rows, practice.balance);
  const insights = [...r.insights, ...p.insights];
  return [`📊 DAY REPORT · ${d}`, r.text, paperSection(paper.today, paper.month), p.text,
    insights.length ? `💡 ${insights.join("\n💡 ")}` : "✅ No warning signs today.", "(P&L before charges)"].join("\n\n");
}
