// Level-2 auto-protect decisions (pure). The Oracle executor (fixed IP) carries the actions out; Supabase decides.
// Owner's daily rules (1 Dec 2026, "use defaults"; to be reviewed monthly):
//  − alerts at 50% / 80% of the daily loss cap
//  − daily loss cap −₹2,000: cancel pending F&O orders + exit all F&O positions, then Kill Switch (NSE_FO, BSE_FO)
//  − per-trade stop: any open F&O position whose open (unrealised) loss reaches ₹1,000 is exited on its own
//  − rising profit floor (no profit cap): once the day reaches +₹1,500, the floor is 70% of the day's best P&L
//    (never below +₹1,000); trading may continue; P&L back at the floor → exit all + lock
//  − max 3 trades a day (a trade = a position opened from flat): after the 3rd, no new F&O positions (any new one is
//    exited at once) and F&O locks as soon as you are flat
// Step 1b (1 Dec 2026, defaults):
//  − good-day rule: after a day of ≥ +₹1,500, today's loss cap = min(normal cap, 50% of yesterday's profit), never below ₹500
//  − monthly target lock: once the month (closed days + today) reaches +₹15,000, no new F&O trades for the rest of the month
//    (open trades may finish; F&O locks once flat and stays locked until the 1st)
//  − monthly profit floor (owner, 1 Dec 2026): once the month's END-OF-DAY total has reached +₹7,000, the month keeps at least
//    the higher of ₹5,000 (10% of capital) and 70% of its best end-of-day total; it only moves up. Checked live during the day:
//    month total (closed days + today's live P&L) at/below the floor → exit all + lock for the rest of the month
//  − while locked, any new F&O position (e.g. after switching the Kill Switch off by hand) is exited at once
//  Dhan − removed 1 Dec 2026 (owner: Dhan is investing-only, F&O switched off there).
// Never opens a position. The only orders ever sent are exits of existing positions.

export interface ProtectCfg {
  loss_limit: number; target: number; floor: number; floor_pct: number; trade_stop: number; max_trades: number;
  good_day: number; good_pct: number; cap_min: number; month_target: number; mfloor_start: number; mfloor_min: number; mfloor_pct: number;
}
export const PROTECT_DEFAULTS: ProtectCfg = { loss_limit: 2000, target: 1500, floor: 1000, floor_pct: 0.7, trade_stop: 1000, max_trades: 3,
  good_day: 1500, good_pct: 0.5, cap_min: 500, month_target: 15000, mfloor_start: 7000, mfloor_min: 5000, mfloor_pct: 0.7 };
export type MonthLock = "MONTH_TARGET" | "MONTH_FLOOR";
/** Monthly profit floor from the best END-OF-DAY month total (null = not active yet). */
export const monthFloor = (bestClose: number, cfg: ProtectCfg = PROTECT_DEFAULTS): number | null =>
  bestClose >= cfg.mfloor_start ? Math.max(cfg.mfloor_min, Math.round(cfg.mfloor_pct * bestClose)) : null;

/** Today's daily loss cap: tighter after a good day (risk at most half of yesterday's profit). */
export function dayCap(yesterday: number | null | undefined, cfg: ProtectCfg = PROTECT_DEFAULTS): number {
  if (yesterday == null || yesterday < cfg.good_day) return cfg.loss_limit;
  return Math.max(cfg.cap_min, Math.min(cfg.loss_limit, Math.round(cfg.good_pct * yesterday)));
}
/** Month so far from closed days (oldest first): total and best end-of-day running total. */
export function monthStats(dayPnls: number[]): { mtd: number; peak: number } {
  let mtd = 0, peak = 0;
  for (const p of dayPnls) { mtd += p; peak = Math.max(peak, mtd); }
  return { mtd, peak };
}

export type Mode = "NORMAL" | "LOSS_EXIT" | "TARGET_PROTECT" | "FLOOR_EXIT" | "LOCKED";
export interface UpDay {
  date: string; alerts: string[]; mode: Mode; allowed?: Record<string, number>; pnl?: number; at?: string;
  peak?: number; trades?: number; maxed?: boolean; sig?: string; trades_at?: number;
  cap?: number; yday?: number | null; mtd?: number; mpeak?: number; month_lock?: MonthLock | null; nfills?: number;
}
export interface UpPos { instrument_token: string; quantity: number; pnl: number; unrealised?: number; realised?: number }
export type Action = { type: "EXIT_ALL" } | { type: "EXIT"; keys: string[] };

export const isFo = (k: string) => k.startsWith("NSE_FO|") || k.startsWith("BSE_FO|");
/** MCX commodity options/futures (owner 10 Dec 2026: journal only; the guard's money rules stay NSE/BSE). */
export const isMcx = (k: string) => k.startsWith("MCX_FO|");
/** Units per lot for MCX contracts (Upstox reports MCX quantities in lots). Longest prefix first; null = unknown. */
const MCX_UNITS: [string, number][] = [["CRUDEOILM", 10], ["CRUDEOIL", 100], ["NATGASMINI", 250], ["NATURALGAS", 1250]];
export const mcxUnits = (symbol: string) => MCX_UNITS.find(([p]) => symbol.toUpperCase().startsWith(p))?.[1] ?? null;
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

/** One decision step for Upstox. Mutates `day`. `trades` = today's trade count when known (else the last known one is kept).
 *  `cfg.loss_limit` should already be today's cap (see dayCap). */
export function upstoxDecide(day: UpDay, positions: UpPos[], cfg: ProtectCfg = PROTECT_DEFAULTS, trades?: number) {
  const pnl = Math.round(positions.reduce((a, p) => a + (Number(p.pnl) || 0), 0));
  const fo = positions.filter((p) => isFo(p.instrument_token));
  const open = fo.filter((p) => Number(p.quantity) !== 0);
  const alerts: string[] = [];
  const actions: Action[] = [];
  const fire = (k: string) => { if (!day.alerts.includes(k)) { day.alerts.push(k); alerts.push(k); } };
  day.pnl = pnl;
  if (trades != null) day.trades = trades;
  if (day.mode === "LOCKED") {
    // locked (day or month): a position that wasn't there when F&O locked means the Kill Switch was switched off by hand → close it
    if (day.allowed) {
      const fresh = fo.filter((p) => Math.abs(Number(p.quantity)) > (day.allowed![p.instrument_token] ?? 0)).map((p) => p.instrument_token);
      if (fresh.length) { actions.push({ type: "EXIT", keys: fresh }); fire("OVERRIDE"); }
    }
    return { pnl, openFo: open.length, alerts, actions, lockNow: false };
  }
  day.peak = Math.max(day.peak ?? 0, pnl);
  // month: closed days (day.mtd) + today's live P&L; the floor comes from the best END-OF-DAY total (day.mpeak, fixed for the day)
  if (day.mtd != null && !day.month_lock && (day.mode === "NORMAL" || day.mode === "TARGET_PROTECT")) {
    const month = day.mtd + pnl, mf = monthFloor(day.mpeak ?? 0, cfg);
    if (month >= cfg.month_target) { day.month_lock = "MONTH_TARGET"; fire("MONTH_TARGET"); }
    else if (mf != null && month <= mf) { day.month_lock = "MONTH_FLOOR"; day.mode = "FLOOR_EXIT"; fire("MONTH_FLOOR"); }
  }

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
    if (!day.maxed && ((day.trades ?? 0) >= cfg.max_trades || day.month_lock === "MONTH_TARGET")) {
      day.maxed = true;
      day.allowed = Object.fromEntries(open.map((p) => [p.instrument_token, Math.abs(Number(p.quantity))]));
      if (!day.month_lock) fire("MAX_TRADES");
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
    case "MONTH_TARGET": return `🏆 ${broker}: MONTH TARGET REACHED — the month is now above +₹${F(cfg.month_target)} (today ${rs(pnl)}). No new F&O trades for the rest of the month; F&O locks once you are flat and stays locked until the 1st. Practice Desk stays open.`;
    case "MONTH_FLOOR": return `📉 ${broker}: the month fell to its profit floor (+₹${F(monthFloor(peak, cfg) ?? cfg.mfloor_min)}, from a best of +₹${F(peak)}). Exiting all F&O positions and locking F&O for the rest of the month — the month's profit is kept. Practice Desk stays open.`;
    case "OVERRIDE": return `⛔ ${broker}: F&O is locked, but a new F&O position appeared (was the Kill Switch switched off?). It is being closed.`;
    case "NEW_AFTER_MAX": return `⛔ ${broker}: a new F&O position after the no-new-trades point (${cfg.max_trades}-trade limit or monthly target) — it is being closed. Practise on the Practice Desk instead.`;
    default: return `${broker}: ${kind}`;
  }
}

export interface Fill { instrument_token: string; transaction_type: string; quantity: number; time?: string; price?: number; symbol?: string }
export interface RoundTrip {
  seq: number; instrument_token: string; symbol: string; side: "LONG" | "SHORT"; qty: number;
  entry_at: string; exit_at: string | null; entry_price: number; exit_price: number | null; pnl: number | null; status: "CLOSED" | "OPEN";
}
/** Today's fills → round-trip trades (a trade opens from flat and ends back at flat; a flip closes one and opens the next). Gross P&L. */
export function buildTrades(fills: Fill[], only: (k: string) => boolean = isFo): RoundTrip[] {
  type S = { net: number; side: "LONG" | "SHORT"; inQ: number; inV: number; outQ: number; outV: number; at: string; sym: string };
  const st = new Map<string, S>(), out: Omit<RoundTrip, "seq">[] = [];
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const close = (k: string, s: S, at: string | null, open: boolean) => out.push({ instrument_token: k, symbol: s.sym, side: s.side, qty: s.inQ, entry_at: s.at,
    exit_at: open ? null : at, entry_price: r2(s.inV / s.inQ), exit_price: s.outQ ? r2(s.outV / s.outQ) : null,
    pnl: open ? null : Math.round(s.side === "LONG" ? s.outV - s.inV : s.inV - s.outV), status: open ? "OPEN" : "CLOSED" });
  for (const f of [...fills].filter((x) => only(String(x.instrument_token))).sort((a, b) => String(a.time ?? "").localeCompare(String(b.time ?? "")))) {
    const k = String(f.instrument_token), px = Number(f.price) || 0, at = String(f.time ?? "");
    let q = (String(f.transaction_type).toUpperCase() === "BUY" ? 1 : -1) * Math.abs(Number(f.quantity));
    while (q !== 0) {
      let s = st.get(k);
      if (!s || s.net === 0) { s = { net: 0, side: q > 0 ? "LONG" : "SHORT", inQ: 0, inV: 0, outQ: 0, outV: 0, at, sym: String(f.symbol ?? k) }; st.set(k, s); }
      const adding = (s.side === "LONG") === (q > 0);
      const take = adding ? Math.abs(q) : Math.min(Math.abs(q), Math.abs(s.net));
      if (adding) { s.inQ += take; s.inV += take * px; } else { s.outQ += take; s.outV += take * px; }
      s.net += Math.sign(q) * take; q -= Math.sign(q) * take;
      if (s.net === 0) { close(k, s, at, false); st.delete(k); }
    }
  }
  for (const [k, s] of st) if (s.net !== 0) close(k, s, null, true);
  return out.sort((a, b) => a.entry_at.localeCompare(b.entry_at)).map((t, i) => ({ seq: i + 1, ...t }));
}

export function mcxTrades(raw: Record<string, any>[]) {
  const fills: Fill[] = raw.filter((f) => isMcx(String(f.instrument_token ?? ""))).map((f) => {
    const sym = String(f.trading_symbol ?? f.tradingsymbol ?? ""), u = mcxUnits(sym);
    return { instrument_token: String(f.instrument_token), transaction_type: String(f.transaction_type), quantity: Number(f.quantity) * (u ?? 1),
      time: String(f.order_timestamp ?? f.exchange_timestamp ?? ""), price: Number(f.average_price), symbol: sym };
  });
  return buildTrades(fills, isMcx).map((t) => {
    const u = mcxUnits(t.symbol);
    return { ...t, lots: u ? t.qty / u : null, pnl: u ? t.pnl : null, note: u ? null : "lot size unknown" };
  });
}
