// Level-2 auto-protect decisions (pure). The Oracle executor (fixed IP) carries the actions out; Supabase decides.
// Owner's daily rules (1 Dec 2026, "use defaults"; to be reviewed monthly):
//  − alerts at 50% / 80% of the daily loss cap
//  − daily loss cap −₹2,000: cancel pending F&O orders + exit all F&O positions, then Kill Switch (NSE_FO, BSE_FO)
//  − per-trade stop: any open F&O position whose open (unrealised) loss reaches ₹1,000 is exited on its own
//  − rising profit floor (no profit cap): once the day reaches +₹1,500, the floor is 70% of the day's best P&L
//    (never below +₹1,000); trading may continue; P&L back at the floor → exit all + lock
//  − max 3 trades a day (a trade = a position opened from flat): after the 3rd, no new F&O positions (any new one is
//    exited at once) and F&O locks as soon as you are flat
//  Dhan − removed 1 Dec 2026 (owner: Dhan is investing-only, F&O switched off there).
// Never opens a position. The only orders ever sent are exits of existing positions.

export interface ProtectCfg { loss_limit: number; target: number; floor: number; floor_pct: number; trade_stop: number; max_trades: number }
export const PROTECT_DEFAULTS: ProtectCfg = { loss_limit: 2000, target: 1500, floor: 1000, floor_pct: 0.7, trade_stop: 1000, max_trades: 3 };

export type Mode = "NORMAL" | "LOSS_EXIT" | "TARGET_PROTECT" | "FLOOR_EXIT" | "LOCKED";
export interface UpDay {
  date: string; alerts: string[]; mode: Mode; allowed?: Record<string, number>; pnl?: number; at?: string;
  peak?: number; trades?: number; maxed?: boolean; sig?: string; trades_at?: number;
}
export interface UpPos { instrument_token: string; quantity: number; pnl: number; unrealised?: number; realised?: number }
export type Action = { type: "EXIT_ALL" } | { type: "EXIT"; keys: string[] };

export const isFo = (k: string) => k.startsWith("NSE_FO|") || k.startsWith("BSE_FO|");
/** Profit floor for a given best-of-day P&L (only meaningful once the target was reached). */
export const floorFor = (peak: number, cfg: ProtectCfg = PROTECT_DEFAULTS) => Math.max(cfg.floor, Math.round(cfg.floor_pct * peak));

/** Count today's trades from Upstox fills: a trade = an F&O position opened from flat (or flipped to the other side). */
export function countTrades(fills: { instrument_token: string; transaction_type: string; quantity: number; time?: string }[]): number {
  const net = new Map<string, number>();
  let n = 0;
  for (const f of [...fills].filter((x) => isFo(String(x.instrument_token))).sort((a, b) => String(a.time ?? "").localeCompare(String(b.time ?? "")))) {
    const k = String(f.instrument_token), prev = net.get(k) ?? 0;
    const now = prev + (String(f.transaction_type).toUpperCase() === "BUY" ? 1 : -1) * Math.abs(Number(f.quantity));
    if ((prev === 0 && now !== 0) || (prev > 0 && now < 0) || (prev < 0 && now > 0)) n++;
    net.set(k, now);
  }
  return n;
}

/** One decision step for Upstox. Mutates `day`. `trades` = today's trade count when known (else the last known one is kept). */
export function upstoxDecide(day: UpDay, positions: UpPos[], cfg: ProtectCfg = PROTECT_DEFAULTS, trades?: number) {
  const pnl = Math.round(positions.reduce((a, p) => a + (Number(p.pnl) || 0), 0));
  const fo = positions.filter((p) => isFo(p.instrument_token));
  const open = fo.filter((p) => Number(p.quantity) !== 0);
  const alerts: string[] = [];
  const actions: Action[] = [];
  const fire = (k: string) => { if (!day.alerts.includes(k)) { day.alerts.push(k); alerts.push(k); } };
  day.pnl = pnl;
  if (trades != null) day.trades = trades;
  if (day.mode === "LOCKED") return { pnl, openFo: open.length, alerts, actions, lockNow: false };
  day.peak = Math.max(day.peak ?? 0, pnl);

  if (day.mode === "NORMAL" || day.mode === "TARGET_PROTECT") {
    if (pnl <= -0.5 * cfg.loss_limit) fire("L50");
    if (pnl <= -0.8 * cfg.loss_limit) fire("L80");
  }
  if (pnl <= -cfg.loss_limit && day.mode !== "LOSS_EXIT") { day.mode = "LOSS_EXIT"; fire("LOSS"); }
  if (day.mode === "NORMAL" && day.peak >= cfg.target) { day.mode = "TARGET_PROTECT"; fire("TARGET"); }
  if (day.mode === "TARGET_PROTECT" && pnl <= floorFor(day.peak, cfg)) { day.mode = "FLOOR_EXIT"; fire("FLOOR"); }

  const exitKeys = new Set<string>();
  if (day.mode === "NORMAL" || day.mode === "TARGET_PROTECT") {
    // per-trade stop on the position's open loss
    for (const p of open) {
      const u = Number(p.unrealised ?? p.pnl) || 0;
      if (u <= -cfg.trade_stop) { exitKeys.add(p.instrument_token); fire(`STOP:${p.instrument_token}`); }
    }
    // max trades: after the Nth trade no new positions; snapshot what is allowed to stay open
    if (!day.maxed && (day.trades ?? 0) >= cfg.max_trades) {
      day.maxed = true;
      day.allowed = Object.fromEntries(open.map((p) => [p.instrument_token, Math.abs(Number(p.quantity))]));
      fire("MAX_TRADES");
    }
    if (day.maxed) {
      const allowed = day.allowed ?? {};
      let fresh = false;
      for (const p of fo) {
        const q = Math.abs(Number(p.quantity)), k = p.instrument_token;
        if (q > (allowed[k] ?? 0)) { exitKeys.add(k); fresh = true; }
        else allowed[k] = Math.min(allowed[k] ?? q, q); // a closed or reduced trade can't be re-opened
      }
      day.allowed = allowed;
      if (fresh) fire("NEW_AFTER_MAX");
    }
  }
  if ((day.mode === "LOSS_EXIT" || day.mode === "FLOOR_EXIT") && open.length) actions.push({ type: "EXIT_ALL" });
  else if (exitKeys.size) actions.push({ type: "EXIT", keys: [...exitKeys] });
  const lockNow = open.length === 0 && !actions.length && (day.mode === "LOSS_EXIT" || day.mode === "FLOOR_EXIT" || Boolean(day.maxed));
  return { pnl, openFo: open.length, alerts, actions, lockNow };
}

const rs = (x: number) => `${x < 0 ? "−" : "+"}₹${Math.abs(x).toLocaleString("en-IN")}`;
export function protectMessage(broker: "Upstox", kind: string, pnl: number, cfg: ProtectCfg = PROTECT_DEFAULTS, peak = 0): string {
  const L = cfg.loss_limit.toLocaleString("en-IN"), F = (x: number) => x.toLocaleString("en-IN");
  if (kind.startsWith("STOP:")) return `✂️ ${broker}: a position reached the −₹${F(cfg.trade_stop)} per-trade stop — exiting that position. Today ${rs(pnl)}.`;
  switch (kind) {
    case "L50": return `⚠️ ${broker}: today ${rs(pnl)} — half of your ₹${L} daily loss cap used. Slow down.`;
    case "L80": return `⚠️ ${broker}: today ${rs(pnl)} of −₹${L}. Last chance to stop.`;
    case "LOSS": return `🛑 ${broker}: DAILY LOSS CAP HIT (${rs(pnl)}). Cancelling F&O orders and exiting all F&O positions, then locking F&O until tomorrow.`;
    case "TARGET": return `🎯 ${broker}: today ${rs(pnl)} — profit protection is ON. No cap: keep going, but if P&L falls to 70% of today's best (now +₹${F(floorFor(Math.max(peak, pnl), cfg))}) everything is closed and F&O locks.`;
    case "FLOOR": return `🔐 ${broker}: P&L fell to the profit floor (${rs(pnl)}, 70% of today's best +₹${F(peak)}). Exiting all F&O positions and locking.`;
    case "MAX_TRADES": return `🔢 ${broker}: trade ${cfg.max_trades} of ${cfg.max_trades} taken. No new F&O trades today — F&O locks as soon as you are flat.`;
    case "NEW_AFTER_MAX": return `⛔ ${broker}: a new F&O position after the ${cfg.max_trades}-trade limit — it is being closed. Practise on the Practice Desk instead.`;
    default: return `${broker}: ${kind}`;
  }
}
