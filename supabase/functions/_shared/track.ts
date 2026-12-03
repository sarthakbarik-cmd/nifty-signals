// Phase 4 paper tracking (every minute while a signal is pending/open). SIGNALS ONLY: no orders.
//  • PENDING  → TRIGGERED as soon as a 1-min candle in the validity window hits the trigger.
//  • TRIGGERED → SL / TARGET (first hit on 1-min candles; same minute → SL) or TIME_EXIT at 15:15.
//  • 90-minute time exit (owner, 3 Dec 2026 — best of the 12-month test: C90 +₹23.8k vs 15:15-only +₹9.1k, trailing stop +₹8.0k):
//    if neither SL nor target is hit, exit at the open of the minute 90 min after entry (stored as TIME_EXIT). Nothing held past 15:15.
//    The trailing-stop code stays available (HOLD.trail) but is OFF.
//  • Paper fill = the option's own 1-min close at the entry and exit minutes (real premiums, so time decay counts).
import { simulateHold } from "./trv2.ts";
import type { Candle } from "./candles.ts";
import type { SignalRow } from "./scan.ts";
import type { StrategySettings } from "./strategy.ts";
import { candleSlot } from "./time.ts";

export interface TrackDeps {
  today: string;
  now: string;                                  // IST HH:MM
  signals: SignalRow[];                         // today's
  oneMin: Candle[];                             // Nifty 1-min, closed candles only, today
  optionCandles: (key: string) => Promise<Candle[]>; // option 1-min, today
  settings: StrategySettings;
  update: (id: number, patch: Partial<SignalRow>) => Promise<void>;
  notify: (text: string) => Promise<void>;
}

const fmt = (x: number) => x.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const fmt0 = (x: number) => Math.round(x).toLocaleString("en-IN");
const addMin = (hhmm: string, m: number) => {
  const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) + m;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Option close at a minute (or the nearest earlier minute). */
export function premiumAt(c: Candle[], hhmm: string): number | null {
  let best: Candle | null = null;
  for (const k of c) if (candleSlot(k.t) <= hhmm) best = k;
  return best ? best.c : null;
}

export const HOLD = { hold: 90, trail: false };
export const EXIT_LABEL = { TARGET: "🎯 TARGET hit", SL: "🛑 SL hit", TIME_EXIT: "⏰ 15:15 exit", HOLD: `⏱ ${HOLD.hold}-min exit`, TRAIL: "🔒 Trailing stop hit" } as const;

/** Current SL/target + 90-min time exit; statuses mapped to the signals table (HOLD/TRAIL kept separately for the message). */
function exitFor(s: SignalRow, oneMin: Candle[], from: string) {
  const ex = simulateHold(s.side, s.trigger, { sl: s.sl, target: s.target, R: s.r }, oneMin, from, s.valid_until, HOLD);
  if (!ex) return null;
  const kind = ex.status === "TIME" ? (ex.exit === "15:15" ? "TIME_EXIT" : "HOLD") : ex.status === "BE" ? "TRAIL" : ex.status;
  const status = kind === "TRAIL" ? "SL" : kind === "HOLD" ? "TIME_EXIT" : kind;
  return { ...ex, kind: kind as keyof typeof EXIT_LABEL, status: status as "SL" | "TARGET" | "TIME_EXIT" };
}

export async function runTrack(d: TrackDeps): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const s of d.signals) {
    const from = addMin(s.b_time, 15);
    if (s.status === "PENDING") {
      const hit = d.oneMin.find((c) => {
        const m = candleSlot(c.t);
        return m >= from && m < s.valid_until && (s.side === "CE" ? c.h >= s.trigger : c.l <= s.trigger);
      });
      if (!hit) continue;
      const m = candleSlot(hit.t);
      const prem = premiumAt(await d.optionCandles(s.option_key!), m);
      const patch: Partial<SignalRow> = { status: "TRIGGERED", triggered_at: `${d.today}T${m}`, reason: `trigger hit at ${m}`, entry_premium: prem ?? s.ltp ?? null };
      await d.update(s.id!, patch);
      Object.assign(s, patch);
      await d.notify(`✅ Trend Rider · NIFTY ${s.side} TRIGGERED at ${m} — Nifty ${s.side === "CE" ? "crossed" : "fell below"} ${fmt(s.trigger)}.\n📝 Paper trade open: Buy ${fmt0(s.strike!)} ${s.side} · ${s.lots} lot(s) @ ~₹${fmt(patch.entry_premium ?? 0)}\nSL Nifty ${fmt(s.sl)} · Target Nifty ${fmt(s.target)} · exit after ${HOLD.hold} min (${addMin(m, HOLD.hold) < "15:15" ? addMin(m, HOLD.hold) : "15:15"}) if neither is hit`);
      out[`${s.b_time}`] = "TRIGGERED";
    }
    if (s.status === "TRIGGERED") {
      const ex = exitFor(s, d.oneMin, from);
      if (!ex) continue; // the 15-min scan saw the trigger before the 1-min data arrived; check next minute
      if (ex.kind === "TIME_EXIT" && d.now < "15:15") { // not finished yet (the 90-min minute hasn't closed)
        if (s.entry_premium == null) {
          const prem = premiumAt(await d.optionCandles(s.option_key!), ex.entry);
          if (prem != null) { await d.update(s.id!, { entry_premium: prem }); s.entry_premium = prem; }
        }
        out[`${s.b_time}`] = "open";
        continue;
      }
      const opt = await d.optionCandles(s.option_key!);
      const entry = s.entry_premium ?? premiumAt(opt, ex.entry) ?? s.ltp ?? 0;
      const exitMin = ex.kind === "TIME_EXIT" ? "15:14" : ex.exit;
      const exit = premiumAt(opt, exitMin) ?? entry;
      const qty = (s.lot_size ?? 0) * (s.lots ?? 1);
      const pnl = Math.round((exit - entry) * qty - d.settings.cost_per_trade);
      const pts = r2((s.side === "CE" ? 1 : -1) * (ex.price - s.trigger));
      const patch: Partial<SignalRow> = {
        status: ex.status, entry_premium: entry, exit_premium: exit, closed_at: `${d.today}T${ex.exit}`, pnl_rs: pnl,
        exit_reason: `${{ TIME_EXIT: "15:15 time exit", HOLD: `${HOLD.hold}-min time exit`, SL: "SL hit", TRAIL: "trailing stop hit", TARGET: "target hit" }[ex.kind]} at ${ex.exit}; Nifty ${fmt(ex.price)} (${pts >= 0 ? "+" : ""}${pts} pts, ${r2(pts / s.r)}R)`,
      };
      await d.update(s.id!, patch);
      Object.assign(s, patch);
      await d.notify([
        `${EXIT_LABEL[ex.kind]} — NIFTY ${fmt0(s.strike!)} ${s.side} (paper)`,
        `Nifty ${fmt(s.trigger)} → ${fmt(ex.price)} (${pts >= 0 ? "+" : ""}${pts} pts, ${r2(pts / s.r)}R) · ${ex.entry}–${ex.exit}`,
        `Premium ₹${fmt(entry)} → ₹${fmt(exit)} × ${qty} qty`,
        `P&L: ${pnl >= 0 ? "+" : "−"}₹${fmt0(Math.abs(pnl))} (after ₹${d.settings.cost_per_trade} costs)`,
      ].join("\n"));
      out[`${s.b_time}`] = ex.status;
    }
  }
  return out;
}
