// Coach phase 2 (owner approved 6 Dec 2026, built 20 Dec 2026). Pure, rule-based, read-only facts about the owner's own trades.
// 1) payoff + expectancy · 2) max profit shown / max loss suffered per real trade (from saved 1-min option candles)
// 4) revenge pattern: entry within 10 min of a loss, or more lots than the trade before. Alerts only — nothing is ever blocked.

export interface CTrade { date: string; seq: number; side?: string | null; qty: number | null; entry_at: string | null; exit_at: string | null;
  entry_price: number | null; pnl: number | null; status?: string | null; mfe_rs?: number | null; mae_rs?: number | null; flags?: string[] | null }
export interface Candle { t: string; o: number; h: number; l: number; c: number }

const F = (x: number) => Math.round(Math.abs(x)).toLocaleString("en-IN");
const rs = (x: number) => `${x < 0 ? "−" : "+"}₹${F(x)}`;
/** Sample-size label: under 10 weak, 10–29 moderate, 30+ strong. */
export const strength = (n: number) => (n >= 30 ? "strong" : n >= 10 ? "moderate" : "weak");
const hhmm = (s: string | null | undefined) => (s ? String(s).slice(11, 16) : "");
const secs = (s: string) => { const t = String(s).slice(11, 19).split(":").map(Number); return t[0] * 3600 + t[1] * 60 + (t[2] || 0); };

export interface Payoff { n: number; wins: number; winPct: number; avgWin: number | null; avgLoss: number | null; ratio: number | null; breakEvenPct: number | null; perTrade: number }
export function payoff(pnls: number[]): Payoff {
  const w = pnls.filter((p) => p > 0), l = pnls.filter((p) => p <= 0);
  const avgWin = w.length ? w.reduce((a, b) => a + b, 0) / w.length : null, avgLoss = l.length ? l.reduce((a, b) => a + b, 0) / l.length : null;
  const ratio = avgWin != null && avgLoss != null && avgLoss < 0 ? avgWin / -avgLoss : null;
  return { n: pnls.length, wins: w.length, winPct: pnls.length ? (w.length / pnls.length) * 100 : 0, avgWin, avgLoss, ratio,
    breakEvenPct: ratio != null ? 100 / (1 + ratio) : null, perTrade: pnls.length ? pnls.reduce((a, b) => a + b, 0) / pnls.length : 0 };
}
export function payoffLine(label: string, p: Payoff): string {
  if (!p.n) return `${label}: no closed trades`;
  return `${label}: ${p.n} trades · won ${Math.round(p.winPct)}%${p.avgWin != null ? ` · avg win ${rs(p.avgWin)}` : ""}${p.avgLoss != null ? ` · avg loss ${rs(p.avgLoss)}` : ""}` +
    `${p.breakEvenPct != null ? ` · needs ${Math.round(p.breakEvenPct)}% to break even` : ""} · ${rs(p.perTrade)} per trade (${strength(p.n)})`;
}

/** Best and worst open P&L (₹) while the trade was held, from 1-min candles after the entry minute up to the exit minute.
 *  The entry minute's candle also holds prices from before the fill, so it is left out; a trade inside one minute → null (too quick to measure). */
export function excursion(t: CTrade, candles: Candle[] | null): { mfe: number; mae: number } | null {
  if (!candles?.length || !t.entry_at || !t.exit_at || t.entry_price == null || !t.qty) return null;
  const a = hhmm(t.entry_at), b = hhmm(t.exit_at);
  const bars = candles.filter((c) => { const m = String(c.t).slice(11, 16); return m > a && m <= b; });
  if (!bars.length) return null;
  const hi = Math.max(...bars.map((c) => c.h)), lo = Math.min(...bars.map((c) => c.l)), q = Math.abs(t.qty), long = (t.side ?? "LONG") !== "SHORT";
  const best = (long ? hi - t.entry_price : t.entry_price - lo) * q, worst = (long ? lo - t.entry_price : t.entry_price - hi) * q;
  return { mfe: Math.round(Math.max(0, best)), mae: Math.round(Math.min(0, worst)) };
}

/** Flags for one day's trades (in seq order). Uses mfe/mae when present. */
export function tradeFlags(day: CTrade[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const ts = [...day].sort((x, y) => x.seq - y.seq);
  ts.forEach((t, i) => {
    const f: string[] = [], prev = ts[i - 1];
    if (prev && prev.pnl != null && prev.pnl < 0 && prev.exit_at && t.entry_at && secs(t.entry_at) - secs(prev.exit_at) < 600) f.push("QUICK_AFTER_LOSS");
    if (prev && prev.qty && t.qty && Math.abs(t.qty) > Math.abs(prev.qty)) f.push("BIGGER_SIZE");
    if (t.pnl != null && t.mfe_rs != null) {
      if (t.pnl > 0 && t.mfe_rs >= 500 && t.pnl < 0.5 * t.mfe_rs) f.push("CUT_WINNER");
      if (t.pnl < 0 && t.mfe_rs >= 300) f.push("GREEN_TO_RED");
    }
    out.set(t.seq, f);
  });
  return out;
}

/** The COACH block inside the 16:00 evening report: today's facts, then the month's patterns with sample-size labels. */
export function coachBlock(today: CTrade[], month: CTrade[], practiceMonth: number[] = []): string[] {
  const closed = (l: CTrade[]) => l.filter((t) => t.pnl != null);
  const lines: string[] = ["🧭 COACH"];
  const td = closed(today).sort((a, b) => a.seq - b.seq);
  for (const t of td) {
    const f = t.flags ?? [], bits: string[] = [];
    if (f.includes("QUICK_AFTER_LOSS")) bits.push("taken within 10 min of a loss");
    if (f.includes("BIGGER_SIZE")) bits.push("more lots than the trade before");
    if (f.includes("CUT_WINNER")) bits.push(`showed ${rs(t.mfe_rs!)}, closed ${rs(t.pnl!)}`);
    if (f.includes("GREEN_TO_RED")) bits.push(`was ${rs(t.mfe_rs!)} up, closed ${rs(t.pnl!)}`);
    if (bits.length) lines.push(`Trade ${t.seq} (${hhmm(t.entry_at)}): ${bits.join(" · ")}`);
    else if (t.mfe_rs != null && t.mae_rs != null) lines.push(`Trade ${t.seq} (${hhmm(t.entry_at)}): best ${rs(t.mfe_rs)} · worst ${rs(t.mae_rs)} · closed ${rs(t.pnl!)}`);
  }
  if (!td.length) lines.push("No real trades today.");
  const m = closed(month);
  if (m.length) {
    lines.push(payoffLine("Month", payoff(m.map((t) => t.pnl!))));
    const after = m.filter((t) => (t.flags ?? []).includes("QUICK_AFTER_LOSS")), big = m.filter((t) => (t.flags ?? []).includes("BIGGER_SIZE"));
    if (after.length) lines.push(`Within 10 min of a loss: ${after.length} trades, ${rs(after.reduce((a, t) => a + t.pnl!, 0))} (${strength(after.length)})`);
    if (big.length) lines.push(`More lots than the trade before: ${big.length} trades, ${rs(big.reduce((a, t) => a + t.pnl!, 0))} (${strength(big.length)})`);
    const bySeq = [1, 2, 3].map((k) => { const g = m.filter((t) => (k === 3 ? t.seq >= 3 : t.seq === k)); return { k, n: g.length, w: g.filter((t) => t.pnl! > 0).length, p: g.reduce((a, t) => a + t.pnl!, 0) }; })
      .filter((g) => g.n);
    if (bySeq.length > 1) lines.push(`By trade of the day: ${bySeq.map((g) => `${g.k === 3 ? "3+" : `#${g.k}`} ${g.w}/${g.n} ${rs(g.p)}`).join(" · ")}`);
  }
  if (practiceMonth.length) lines.push(payoffLine("Practice month", payoff(practiceMonth)));
  return lines;
}

/** Live nudges from today's round trips (executor fills): a losing close → "wait 15 minutes"; a quick or bigger re-entry → flag. */
export interface NudgeState { closed: number[]; opened: number[] }
export function nudges(trades: CTrade[], st: NudgeState): { messages: string[]; state: NudgeState } {
  const s: NudgeState = { closed: [...(st.closed ?? [])], opened: [...(st.opened ?? [])] }, msgs: string[] = [];
  const ts = [...trades].sort((a, b) => a.seq - b.seq);
  const flags = tradeFlags(ts);
  for (const t of ts) {
    if (!s.opened.includes(t.seq)) {
      s.opened.push(t.seq);
      const f = flags.get(t.seq) ?? [];
      const why = [f.includes("QUICK_AFTER_LOSS") ? "within 10 minutes of a loss" : "", f.includes("BIGGER_SIZE") ? "with more lots than the last trade" : ""].filter(Boolean);
      if (why.length) msgs.push(`🧭 Trade ${t.seq} opened ${why.join(" and ")}. This is the pattern that cost the most this month.`);
    }
    if (t.status === "CLOSED" && t.pnl != null && !s.closed.includes(t.seq)) {
      s.closed.push(t.seq);
      if (t.pnl < 0) msgs.push(`🧭 Trade ${t.seq} closed at ${rs(t.pnl)}. Wait 15 minutes before the next one.`);
    }
  }
  return { messages: msgs, state: s };
}
