// Practice (paper) trading rules + the real-account discipline watcher. Pure: no I/O.
// Practice: see PRACTICE_DEFAULTS below (rules removed 1 Dec 2026).
//  Trailing (optional per trade): at +1×SL → SL to entry; at +1.5×SL → lock +0.5×SL; then trail 1×SL behind the high.
//  Watcher (backup while the Oracle server is offline; read-only + Kill Switch): alerts at 50% / 80% of the loss cap; at the loss cap
//            the F&O segments are locked with Upstox's Kill Switch as soon as no F&O position is open. Never places orders.

// 1 Dec 2026 (owner): the Practice Desk is now a plain ₹50,000 paper account with NO discipline rules — no trade count, loss lock,
// cooldown or ₹ cap, and SL / target are optional — so the owner's natural pattern can be studied. The only check: a trade's premium
// must fit the available balance (capital + closed P&L since `capital_from` − premium in open trades). Intraday: open trades close at 15:15.
export interface PracticeRules { capital: number; capital_from: string; cost: number; slippage: number }
export const PRACTICE_DEFAULTS: PracticeRules = { capital: 50000, capital_from: "2026-12-01", cost: 60, slippage: 0.5 };

export const UNDERLYINGS: Record<string, { key: string; tgt: number; sl: number; step: number }> = {
  "NIFTY": { key: "NSE_INDEX|Nifty 50", tgt: 20, sl: 10, step: 50 },
  "BANKNIFTY": { key: "NSE_INDEX|Nifty Bank", tgt: 40, sl: 20, step: 100 },
  "FINNIFTY": { key: "NSE_INDEX|Nifty Fin Service", tgt: 20, sl: 10, step: 50 },
  "MIDCPNIFTY": { key: "NSE_INDEX|NIFTY MID SELECT", tgt: 20, sl: 10, step: 25 },
  "SENSEX": { key: "BSE_INDEX|SENSEX", tgt: 40, sl: 20, step: 100 },
  "BANKEX": { key: "BSE_INDEX|BANKEX", tgt: 40, sl: 20, step: 100 },
};

export interface PTrade {
  id?: number; date: string; status: string; qty: number; entry_price: number; sl_price: number; target_price: number;
  sl_pts: number; tgt_pts: number; trail: boolean; high_water: number; exit_at?: string | null; pnl_rs?: number | null;
  buy_charges?: number | null; // set = real Upstox charges (from 2 Dec 2026); null = the old flat ₹60 per trade
}

// --------------------------------------------------------------------------- charges (owner, 2 Dec 2026: real formula instead of flat ₹60)
// Upstox brokerage page (rates effective Mar/Apr 2026), NSE index options: brokerage ₹20 per executed order · STT 0.15% of premium on
// the SELL side · NSE transaction charge 0.03553% of premium (IPFT included) · SEBI ₹10 per crore · stamp duty 0.003% on the BUY side ·
// GST 18% on brokerage + transaction charges.
export const CHARGES = { brokerage: 20, stt_sell: 0.0015, exch: 0.0003553, sebi: 10 / 1e7, stamp_buy: 0.00003, gst: 0.18 };
export interface LegCharges { brokerage: number; stt: number; exch: number; sebi: number; stamp: number; gst: number; total: number }
/** Charges for one leg (buy or sell) on `premium` = price × qty. */
export function legCharges(premium: number, side: "BUY" | "SELL", c = CHARGES): LegCharges {
  const brokerage = premium > 0 ? c.brokerage : 0, exch = premium * c.exch, sebi = premium * c.sebi;
  const stt = side === "SELL" ? premium * c.stt_sell : 0, stamp = side === "BUY" ? premium * c.stamp_buy : 0;
  const gst = c.gst * (brokerage + exch + sebi);
  return { brokerage, stt: r2(stt), exch: r2(exch), sebi: r2(sebi), stamp: r2(stamp), gst: r2(gst), total: r2(brokerage + exch + sebi + stt + stamp + gst) };
}
/** Total charges of a closed practice trade at `exit` (real formula when the trade has buy_charges, else the flat cost). */
export function tradeCharges(t: Pick<PTrade, "qty" | "entry_price" | "buy_charges">, exit: number, r: PracticeRules = PRACTICE_DEFAULTS): number {
  if (t.buy_charges == null) return r.cost;
  return r2(t.buy_charges + legCharges(exit * t.qty, "SELL").total);
}
/** P&L of a practice trade closed at `exit`, after charges. */
export const tradePnl = (t: Pick<PTrade, "qty" | "entry_price" | "buy_charges">, exit: number, r: PracticeRules = PRACTICE_DEFAULTS) =>
  Math.round((exit - t.entry_price) * t.qty - tradeCharges(t, exit, r));

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Paper account: balance = capital + closed P&L since capital_from; available = balance − premium held in open trades. */
export function practiceAccount(trades: PTrade[], r: PracticeRules = PRACTICE_DEFAULTS) {
  const mine = trades.filter((t) => t.date >= r.capital_from);
  const realised = mine.filter((t) => t.status !== "OPEN").reduce((a, t) => a + (t.pnl_rs ?? 0), 0);
  const inUse = mine.filter((t) => t.status === "OPEN").reduce((a, t) => a + t.entry_price * t.qty, 0);
  const balance = Math.round(r.capital + realised);
  return { balance, in_use: Math.round(inUse), available: Math.round(balance - inUse) };
}

/** Why a new practice trade is refused (null = allowed): only when its premium + buy charges exceed the available balance. */
export function practiceGate(all: PTrade[], cost: number, r: PracticeRules = PRACTICE_DEFAULTS, charges = r.cost): string | null {
  const a = practiceAccount(all, r);
  if (cost + charges > a.available) return `not enough paper balance: this trade needs ₹${Math.round(cost + charges).toLocaleString("en-IN")}, available ₹${a.available.toLocaleString("en-IN")}`;
  return null;
}

/** Step trailing; returns the new SL (never lower). Needs a stop-loss to trail. */
export function trailSl(t: PTrade, high: number): number {
  if (!t.trail || !(t.sl_pts > 0)) return t.sl_price;
  const gain = high - t.entry_price, s = t.sl_pts;
  let sl = t.sl_price;
  if (gain >= s) sl = Math.max(sl, t.entry_price);
  if (gain >= 1.5 * s) sl = Math.max(sl, t.entry_price + 0.5 * s);
  if (gain >= 1.5 * s) sl = Math.max(sl, high - s);
  return r2(sl);
}

/** One price update for an open trade: new high/SL, and an exit if the (optional) SL or target is hit. */
export function practiceTick(t: PTrade, ltp: number, r: PracticeRules = PRACTICE_DEFAULTS) {
  const high = Math.max(t.high_water, ltp);
  const sl = trailSl({ ...t, high_water: high }, high);
  const pnl = (p: number) => tradePnl(t, p, r);
  if (t.sl_pts > 0 && ltp <= sl) return { high, sl, exit: { status: sl > t.entry_price ? "TRAIL" : sl === t.entry_price ? "BREAKEVEN" : "SL", price: r2(ltp - r.slippage), pnl: pnl(ltp - r.slippage) } };
  if (t.tgt_pts > 0 && ltp >= t.target_price) return { high, sl, exit: { status: "TARGET", price: r2(ltp - r.slippage), pnl: pnl(ltp - r.slippage) } };
  return { high, sl, exit: null };
}

// --------------------------------------------------------------------------- real-account watcher
export interface GuardCfg { loss_limit: number; target: number }
export interface GuardDay { date: string; alerts: string[]; trigger?: "LOSS" | null; locked_by_app?: boolean; locked_at?: string | null; segments?: string[] }

export interface Position { instrument_token: string; quantity: number; pnl: number }
export const FO = (p: Position) => p.instrument_token.startsWith("NSE_FO|") || p.instrument_token.startsWith("BSE_FO|");

/** Decide alerts and whether to lock. Alerts fire once per day each. */
export function guardStep(day: GuardDay, positions: Position[], cfg: GuardCfg) {
  const pnl = Math.round(positions.filter(FO).reduce((a, p) => a + (Number(p.pnl) || 0), 0)); // index options only (owner 11 Dec 2026)
  const openFo = positions.filter((p) => FO(p) && Number(p.quantity) !== 0).length;
  const alerts: string[] = [];
  const fire = (k: string) => { if (!day.alerts.includes(k)) { day.alerts.push(k); alerts.push(k); } };
  if (pnl <= -0.5 * cfg.loss_limit) fire("L50");
  if (pnl <= -0.8 * cfg.loss_limit) fire("L80");
  if (pnl <= -cfg.loss_limit) { fire("LOSS"); day.trigger ??= "LOSS"; }
  if (pnl >= cfg.target) fire("TARGET"); // no profit cap: the target only alerts (the floor needs the Oracle server's exits)
  const lockNow = Boolean(day.trigger) && !day.locked_by_app && openFo === 0;
  return { pnl, openFo, alerts, lockNow };
}

export function guardMessage(kind: string, pnl: number, cfg: GuardCfg, openFo: number): string {
  const rs = (x: number) => `${x < 0 ? "−" : "+"}₹${Math.abs(x).toLocaleString("en-IN")}`;
  switch (kind) {
    case "L50": return `⚠️ Real account: today ${rs(pnl)} — half of your ₹${cfg.loss_limit.toLocaleString("en-IN")} daily limit used. Slow down.`;
    case "L80": return `⚠️ Real account: today ${rs(pnl)} of −₹${cfg.loss_limit.toLocaleString("en-IN")}. Last chance to stop.`;
    case "LOSS": return `🛑 DAILY LOSS CAP HIT (${rs(pnl)}). ${openFo ? "Close your open position now — " : ""}F&O will lock for 12 hours ${openFo ? "the moment you are flat" : "now"}.`;
    case "TARGET": return `🎯 Today ${rs(pnl)}. The guard server is offline, so the profit floor isn't enforced right now — protect this profit yourself.`;
    default: return kind;
  }
}
