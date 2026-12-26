// End-of-day Telegram report (step 2a, owner 1 Dec 2026): 1) real Upstox trades, 2) paper strategies, 3) Practice Desk.
// Pure formatting + analysis; the trader function gathers the rows and sends the text after the 15:50 journal.

export interface RealDay { pnl: number; peak: number; trades: number | null; cap: number | null; lock_reason: string | null; alerts: string[] }
export interface RealTrade { seq: number; symbol: string; side: string; qty: number; entry_at: string; exit_at: string | null; entry_price: number; exit_price: number | null; pnl: number | null; status: string }
export interface PaperSignal { status: string; pnl_rs: number | null; side?: string; date?: string }
export interface BreakoutDay { date: string; status: string; reason?: string | null; side?: string | null; entry_time?: string | null; exit_time?: string | null; pnl_rs: number | null }
export interface PracticeRow { status: string; pnl_rs: number | null; entry_at: string; exit_at: string | null; symbol?: string | null; qty?: number }
export interface SigRow { kind: string; dir: string; time: string; status: string; pts: number | null; opt_pnl: number | null; sent?: boolean; practice_only?: boolean }
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** One Signal Desk line: today's alerts with results, plus the month's record. */
export interface SigNote { morning: "UP" | "DOWN" | null; blocked: { time: string; kind: string; dir: string; why: string }[] }
/** "Why no signal" (owner 6 Dec 2026): the 09:20 bias and the setups the live filter blocked. */
export function whyLine(note: SigNote | null | undefined, alerts: number): string {
  if (!note) return "";
  const b = note.blocked.map((x) => `${x.kind} ${x.dir === "LONG" ? "↑" : "↓"} ${x.time} (${x.why})`);
  const bias = `09:20 bias ${note.morning === "UP" ? "↑" : note.morning === "DOWN" ? "↓" : "none"}`;
  if (b.length) return `\n  ${bias} · ${plural(b.length, "setup")} blocked: ${b.join("; ")}`;
  return alerts ? "" : `\n  ${bias} · no setup formed`;
}
export function signalLine(today: SigRow[], month: SigRow[], note?: SigNote | null): string {
  return signalBase(today, month) + whyLine(note, today.length);
}
function signalBase(today: SigRow[], month: SigRow[]): string {
  const done = (r: SigRow[]) => r.filter((x) => ["HIT", "MISS", "TIME"].includes(x.status));
  const t = today.map((x) => `${x.kind} ${x.dir === "LONG" ? "↑" : "↓"} ${x.time} ${x.status === "OPEN" ? "open" : `${x.status} ${x.pts != null ? `${x.pts > 0 ? "+" : ""}${Math.round(x.pts)} pts` : ""}`}${x.opt_pnl != null ? ` (option ${rs(x.opt_pnl)})` : ""}${x.practice_only ? " · practice" : ""}`);
  const m = done(month), hit = m.filter((x) => x.status === "HIT").length;
  const pts = m.reduce((a, x) => a + (x.pts ?? 0), 0), opt = m.reduce((a, x) => a + (x.opt_pnl ?? 0), 0);
  return `Signal Desk: ${t.length ? `today ${t.join("; ")}` : "no alert today"} · month ${plural(m.length, "alert")}${m.length ? `, ${Math.round((hit / m.length) * 100)}% hit, ${pts >= 0 ? "+" : ""}${Math.round(pts)} pts, option ${rs(opt)}` : ""}`;
}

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

const BRK_TXT: Record<string, string> = { TARGET: "target", SL: "SL", TRAIL: "trailing SL", CAP: "₹2,000 option stop", EMERGENCY: "₹3,000 emergency stop", TIME: "15:15 exit", FLIP: "Supertrend exit" };
/** A paper setup beside Trend Rider (range breakout, DD Nifty; owner 26 Dec 2026). */
export interface PaperSetup { name: string; today: BreakoutDay | null; month: BreakoutDay[] }
/** Its summary line. null `today` = the day wasn't worked out. */
export function setupLine({ name, today, month }: PaperSetup): string {
  const m = month.filter((x) => x.pnl_rs != null), win = m.filter((x) => (x.pnl_rs ?? 0) > 0).length;
  const t = !today ? "not worked out" : today.pnl_rs != null ? `${today.side} ${today.entry_time}→${today.exit_time} ${rs(today.pnl_rs)} (${BRK_TXT[today.status] ?? today.status})`
    : today.status === "NO_PRICE" ? `${today.side} ${today.entry_time}, no option prices` : "no setup";
  return `${name}: today ${t} · month ${rs(m.reduce((a, x) => a + (x.pnl_rs ?? 0), 0))} (${plural(m.length, "trade")}${m.length ? `, ${Math.round((win / m.length) * 100)}% won` : ""})`;
}

export function paperSection(trToday: PaperSignal[], trMonth: PaperSignal[], sigToday: SigRow[] = [], sigMonth: SigRow[] = [], sigNote: SigNote | null = null, setups: PaperSetup[] = []): string {
  const closed = (r: PaperSignal[]) => r.filter((s) => ["TARGET", "SL", "TIME_EXIT"].includes(s.status) && s.pnl_rs != null);
  const today = closed(trToday), month = closed(trMonth);
  const sum = (r: PaperSignal[]) => r.reduce((a, s) => a + (s.pnl_rs ?? 0), 0);
  const win = month.length ? Math.round((month.filter((s) => (s.pnl_rs ?? 0) > 0).length / month.length) * 100) : 0;
  const todayTxt = today.length ? `${today.length} trade${today.length === 1 ? "" : "s"} ${rs(sum(today))} (${today.map((s) => s.status).join(", ")})`
    : trToday.length ? `${trToday.length} setup${trToday.length === 1 ? "" : "s"}, no trade closed` : "no setup";
  return ["2️⃣ SIGNALS (paper)", `Trend Rider: today ${todayTxt} · month ${rs(sum(month))} (${plural(month.length, "trade")}${month.length ? `, ${win}% won` : ""})`,
    ...setups.map(setupLine),
    signalLine(sigToday, sigMonth, sigNote)].join("\n");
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
  paper: { today: PaperSignal[]; month: PaperSignal[]; sigToday?: SigRow[]; sigMonth?: SigRow[]; sigNote?: SigNote | null; setups?: PaperSetup[] }, practice: { rows: PracticeRow[]; balance: number | null }): string {
  const d = new Date(date + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });
  const r = realSection(real.day, real.trades, real.month), p = practiceSection(practice.rows, practice.balance);
  const insights = [...r.insights, ...p.insights];
  return [`📊 DAY REPORT · ${d}`, r.text, paperSection(paper.today, paper.month, paper.sigToday, paper.sigMonth, paper.sigNote, paper.setups), p.text,
    insights.length ? `💡 ${insights.join("\n💡 ")}` : "✅ No warning signs today.", "(P&L before charges)"].join("\n\n");
}

// --------------------------------------------------------------------------- monthly report (step 2c)
export interface MonthDay { date: string; pnl: number; peak: number | null; trades: number | null; lock_reason: string | null; alerts: string[] | null }
export interface MonthTrade { date: string; seq: number; entry_at: string; pnl: number | null; status: string }

/** Hour bucket "09", "10", … of a trade's entry (Upstox exchange time is IST text; practice times are ISO). */
const hourOf = (s: string) => hm(s).slice(0, 2);

export function monthReport(month: string, days: MonthDay[], trades: MonthTrade[], practice: PracticeRow[], paper: PaperSignal[],
  cfg: { target: number; floor: number | null; lock: string | null; capital: number }, sig: SigRow[] = [], setups: { name: string; rows: BreakoutDay[] }[] = []): string {
  const name = new Date(month + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const lines = [`🗓️ MONTH REPORT · ${name}`];
  const total = days.reduce((a, d) => a + d.pnl, 0), traded = days.filter((d) => (d.trades ?? 1) > 0 || d.pnl !== 0);
  const green = traded.filter((d) => d.pnl > 0).length;
  const best = [...traded].sort((a, b) => b.pnl - a.pnl)[0], worst = [...traded].sort((a, b) => a.pnl - b.pnl)[0];
  const dm = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
  // month equity: best end-of-day total vs where it ended
  let run = 0, peakRun = 0; for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) { run += d.pnl; peakRun = Math.max(peakRun, run); }
  const gaveBackDays = traded.reduce((a, d) => a + Math.max(0, (d.peak ?? d.pnl) - d.pnl), 0);
  lines.push("", "1️⃣ REAL · Upstox",
    `Month ${rs(total)} (${Math.round((total / cfg.capital) * 100)}% of ₹${F(cfg.capital)}) · target +₹${F(cfg.target)}${cfg.lock ? ` · 🔒 ${cfg.lock === "MONTH_TARGET" ? "target reached" : "month floor"}` : ""}`,
    `Days traded ${traded.length} · ${green} green / ${traded.length - green} red${traded.length ? ` (${Math.round((green / traded.length) * 100)}%)` : ""}`);
  if (best) lines.push(`Best day ${dm(best.date)} ${rs(best.pnl)} · worst ${dm(worst.date)} ${rs(worst.pnl)}`);
  if (peakRun > 0) lines.push(`Month's best close ${rs(peakRun)} · ended ${rs(total)}${peakRun > total ? ` (gave back ₹${F(peakRun - total)})` : ""}`);
  if (gaveBackDays > 0) lines.push(`Given back inside days (best of day → close): ₹${F(gaveBackDays)}`);
  // trade number analysis
  const closed = trades.filter((t) => t.status === "CLOSED" && t.pnl != null);
  if (closed.length) {
    const by = (f: (t: MonthTrade) => boolean) => { const r = closed.filter(f); return { n: r.length, p: r.reduce((a, t) => a + (t.pnl ?? 0), 0), w: r.filter((t) => (t.pnl ?? 0) > 0).length }; };
    const t1 = by((t) => t.seq === 1), t2 = by((t) => t.seq === 2), t3 = by((t) => t.seq >= 3);
    const fmt = (l: string, x: { n: number; p: number; w: number }) => x.n ? `${l} ${rs(x.p)} (${x.w}/${x.n} won)` : `${l} –`;
    lines.push(`By trade number: ${fmt("#1", t1)} · ${fmt("#2", t2)} · ${fmt("#3+", t3)}`);
    const hours = new Map<string, number>();
    for (const t of closed) hours.set(hourOf(t.entry_at), (hours.get(hourOf(t.entry_at)) ?? 0) + (t.pnl ?? 0));
    const hs = [...hours.entries()].sort((a, b) => b[1] - a[1]);
    if (hs.length > 1) lines.push(`Best hour ${hs[0][0]}:00 ${rs(hs[0][1])} · weakest ${hs[hs.length - 1][0]}:00 ${rs(hs[hs.length - 1][1])}`);
  }
  // rules
  const count = (pred: (d: MonthDay) => boolean) => traded.filter(pred).length;
  const stops = traded.reduce((a, d) => a + (d.alerts ?? []).filter((x) => x.startsWith("STOP:")).length, 0);
  const ruleBits = [
    count((d) => d.lock_reason === "LOSS") ? `loss cap ${count((d) => d.lock_reason === "LOSS")} day(s)` : "",
    count((d) => d.lock_reason === "FLOOR") ? `profit floor ${count((d) => d.lock_reason === "FLOOR")} day(s)` : "",
    count((d) => d.lock_reason === "MAX_TRADES") ? `3-trade limit ${count((d) => d.lock_reason === "MAX_TRADES")} day(s)` : "",
    stops ? `per-trade stop ×${stops}` : "",
  ].filter(Boolean);
  if (ruleBits.length) lines.push(`Rules that stepped in: ${ruleBits.join(" · ")}`);
  // paper + practice
  const pc = paper.filter((s) => ["TARGET", "SL", "TIME_EXIT"].includes(s.status) && s.pnl_rs != null);
  const pSum = pc.reduce((a, s) => a + (s.pnl_rs ?? 0), 0);
  const sd = sig.filter((x) => ["HIT", "MISS", "TIME"].includes(x.status)), sdHit = sd.filter((x) => x.status === "HIT").length;
  const byKind = new Map<string, { n: number; hit: number }>();
  for (const x of sd) { const k = byKind.get(x.kind) ?? { n: 0, hit: 0 }; k.n++; if (x.status === "HIT") k.hit++; byKind.set(x.kind, k); }
  lines.push("", "2️⃣ SIGNALS (paper)", `Trend Rider ${rs(pSum)} · ${plural(pc.length, "trade")}${pc.length ? ` · ${Math.round((pc.filter((s) => (s.pnl_rs ?? 0) > 0).length / pc.length) * 100)}% won` : ""}`,
    ...setups.flatMap(({ name, rows }) => { const bd = rows.filter((x) => x.pnl_rs != null); return bd.length ? [`${name} ${rs(bd.reduce((a, x) => a + (x.pnl_rs ?? 0), 0))} · ${plural(bd.length, "trade")} · ${Math.round((bd.filter((x) => (x.pnl_rs ?? 0) > 0).length / bd.length) * 100)}% won`] : []; }),
    `Signal Desk ${plural(sd.length, "alert")}${sd.length ? ` · ${Math.round((sdHit / sd.length) * 100)}% hit · ${Math.round(sd.reduce((a, x) => a + (x.pts ?? 0), 0))} pts · option ${rs(sd.reduce((a, x) => a + (x.opt_pnl ?? 0), 0))}` : ""}`
      + (byKind.size ? `\n  ${[...byKind].map(([k, v]) => `${k} ${v.hit}/${v.n}`).join(" · ")}` : ""));
  const pr = practice.filter((r) => r.status !== "OPEN" && r.pnl_rs != null);
  const prSum = pr.reduce((a, r) => a + (r.pnl_rs ?? 0), 0), prDays = new Set(pr.map((r) => r.entry_at.slice(0, 10))).size;
  lines.push("", "3️⃣ PRACTICE DESK", pr.length ? `${rs(prSum)} · ${plural(pr.length, "trade")} on ${plural(prDays, "day")} · ${Math.round((pr.filter((r) => (r.pnl_rs ?? 0) > 0).length / pr.length) * 100)}% won · avg ${(pr.length / Math.max(1, prDays)).toFixed(1)} trades/day`
    : "No practice trades this month.");
  // invest
  lines.push("", total > 0 ? `💰 Invest 50% ≈ ₹${F(Math.round(total / 2 / 100) * 100)} in your Dhan mutual fund (withdraw from Upstox to bank → buy on Dhan).`
    : "📒 No profit this month — nothing to invest.", "Review the rules together this weekend: what to keep, what to change.", "💾 Backup: Data & Logs → Download backup (.zip) — save it to iCloud / Google Drive.", "(P&L before charges)");
  return lines.join("\n");
}
