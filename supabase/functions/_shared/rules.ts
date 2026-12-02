// Settings → My rules (owner, 2 Dec 2026): asymmetric rule changes.
// Tightening a rule takes effect at once; loosening (and any capital change) waits until the 1st of next month,
// so rules can't be relaxed in the heat of a losing day. Pure: the trader function stores and applies the result.

export type Dir = "lower" | "higher" | "month"; // which direction is TIGHTER ("month" = always from next month)
export interface RuleSpec { key: string; label: string; tighter: Dir; min: number; max: number; step: number; unit: "rs" | "n" | "pct" }

/** Editable rules, by their app_config.settings key. */
export const RULES: RuleSpec[] = [
  { key: "guard_loss", label: "Daily loss cap", tighter: "lower", min: 500, max: 20000, step: 100, unit: "rs" },
  { key: "guard_trade_stop", label: "Per-trade stop", tighter: "lower", min: 200, max: 20000, step: 100, unit: "rs" },
  { key: "guard_max_trades", label: "Max trades a day", tighter: "lower", min: 1, max: 10, step: 1, unit: "n" },
  { key: "guard_target", label: "Profit protection starts at", tighter: "lower", min: 500, max: 50000, step: 100, unit: "rs" },
  { key: "guard_floor_pct", label: "Profit floor keeps (of the day's best)", tighter: "higher", min: 0.5, max: 0.9, step: 0.05, unit: "pct" },
  { key: "guard_month_target", label: "Monthly target (locks the month)", tighter: "lower", min: 1000, max: 500000, step: 500, unit: "rs" },
  { key: "guard_capital", label: "Trading capital", tighter: "month", min: 10000, max: 10000000, step: 1000, unit: "rs" },
];

export interface Split { now: Record<string, number>; later: Record<string, number>; cancel: string[]; errors: string[] }

/** Sort requested changes into "apply now" (tighter) and "from next month" (looser / capital). Unchanged values cancel a pending change. */
export function splitChanges(current: Record<string, number>, changes: Record<string, unknown>): Split {
  const out: Split = { now: {}, later: {}, cancel: [], errors: [] };
  for (const [key, raw] of Object.entries(changes)) {
    const spec = RULES.find((r) => r.key === key);
    if (!spec) { out.errors.push(`${key}: not an editable rule`); continue; }
    const v = Number(raw);
    if (!Number.isFinite(v) || v < spec.min || v > spec.max) { out.errors.push(`${spec.label}: must be between ${spec.min} and ${spec.max}`); continue; }
    const value = spec.unit === "pct" ? Math.round(v * 100) / 100 : Math.round(v);
    const cur = current[key];
    if (value === cur) { out.cancel.push(key); continue; }
    const tighter = spec.tighter === "lower" ? value < cur : spec.tighter === "higher" ? value > cur : false;
    if (tighter) { out.now[key] = value; out.cancel.push(key); } else out.later[key] = value;
  }
  // a per-trade stop can't be bigger than the daily cap (checked against the cap that applies today)
  const cap = out.now.guard_loss ?? current.guard_loss, stop = out.now.guard_trade_stop ?? current.guard_trade_stop;
  if (stop > cap) out.errors.push("Per-trade stop can't be bigger than the daily loss cap");
  return out;
}

/** "YYYY-MM-01" of the month after `date`. */
export const nextMonthStart = (date: string) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 1)).toISOString().slice(0, 10);

export function fmtRule(key: string, v: number): string {
  const spec = RULES.find((r) => r.key === key);
  if (!spec) return String(v);
  if (spec.unit === "pct") return `${Math.round(v * 100)}%`;
  if (spec.unit === "n") return String(v);
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}
