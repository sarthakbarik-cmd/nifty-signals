// Edge Function `trader` — Practice (paper) trading + the real-account discipline watcher (Level-2 auto-protect brain).
// This function itself never sends an order. It reads positions, switches Upstox's Kill Switch for NSE_FO/BSE_FO,
// and tells the paired Oracle executor (fixed IP) when to EXIT existing Upstox F&O positions. (Dhan removed 1 Dec 2026.)
//
// Owner (dashboard JWT): underlyings | expiries {u} | chain {u, expiry} | state | place | close {id} | tick
//                        exec_approve {id} | exec_revoke {id} | feed_url | chart {key, days}
//                        rules | rules_set {changes} | rules_cancel | telegram_test   (Settings page)
//                        modify {id, sl_price, target_price, trail} | close_all        (Practice Desk positions)
// Scheduler (x-cron-secret): guard — every minute 08:45–15:50 IST (F&O trades until 15:45 from 7 Dec 2026): morning unlock, server heartbeat check,
//                        practice backup tick, and the 1-minute Upstox watcher ONLY while the Oracle server is offline.
//                        journal — 15:50 IST (after the 15:45 F&O close): today's real Upstox result + round-trip trades → real_days / real_trades,
//                        then the end-of-day Telegram report (real · paper · Practice Desk). report {date?} re-sends it.
//                        On the month's last trading day also the monthly report (month_report {month?} re-sends it).
//                        health {report?} — 23:25 IST daily: data-size / function-call alerts; quarterly Data-health report.
// Research listener (same Oracle server, same id + secret, checked WITHOUT touching last_seen): research_in {event, msg_id, date, text}
//                        — Angel One index-option research calls, paper-tracked by the guard tick (see _shared/research.ts). Paper only.
// Oracle executor (own id + secret, paired from the dashboard): exec_hello | exec_sync — every 5 s; Supabase decides,
//                        the executor (fixed IP) carries out exits. Never opens a position.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";
import {
  type GuardDay, guardMessage, guardStep, legCharges, type Position, PRACTICE_DEFAULTS, practiceAccount, practiceGate, type PracticeRules, practiceTick, type PTrade,
  tradeCharges, tradePnl, UNDERLYINGS,
} from "../_shared/practice.ts";
import { sendTelegram } from "../_shared/notify.ts";
import { dayReport, monthReport, type SigNote } from "../_shared/report.ts";
import { fmtRule, nextMonthStart, RULES, splitChanges } from "../_shared/rules.ts";
import { type Bar, callStatus, contractId, entryMessage, parseResearch, type RCall, simulateCall } from "../_shared/research.ts";
import { type RealTrade, shadowRow } from "../_shared/tradeshadow.ts";
import { coachBlock, type CTrade, excursion, nudges, type NudgeState, tradeFlags } from "../_shared/coach.ts";
import { buildTrades, countTrades, dayCap, type Fill, floorFor, isFo, monthFloor, monthStats, PROTECT_DEFAULTS, type ProtectCfg, protectMessage, type UpDay, upstoxDecide, type UpPos } from "../_shared/protect.ts";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
class HttpError extends Error { constructor(public status: number, m: string) { super(m); } }
const env = (k: string) => Deno.env.get(k) ?? undefined;
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const ist = (d = new Date()) => { const t = new Date(d.getTime() + 330 * 60_000); return { date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`, hhmm: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}` }; };
const wd = (d: string) => (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7;

function admin(): SupabaseClient {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}
const db = admin();
async function cfg<T = any>(key: string): Promise<T | null> { const { data } = await db.from("app_config").select("value").eq("key", key).maybeSingle(); return (data?.value as T) ?? null; }
async function setCfg(key: string, value: unknown) { const { error } = await db.from("app_config").upsert({ key, value, updated_at: new Date().toISOString() }); if (error) throw new Error(error.message); }
async function log(level: string, message: string, data: Record<string, unknown> = {}) { try { await db.from("logs").insert({ job: "trader", level, message, data }); } catch { /* never break */ } }
async function telegram(text: string) { const app = await cfg<{ dashboard_url?: string }>("app"); await sendTelegram(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), text, app?.dashboard_url); }
// Same warning every 5 s is noise: log a repeated message at most once per 10 minutes (per function instance).
const lastLogged = new Map<string, number>();
async function logThrottled(level: string, message: string) {
  const k = message.slice(0, 120), now = Date.now();
  if (now - (lastLogged.get(k) ?? 0) < 600_000) return;
  lastLogged.set(k, now);
  await log(level, message);
}
async function token(): Promise<string | null> { const { data } = await db.rpc("srv_get_token"); return (data as string) ?? null; }

async function up(path: string, init: RequestInit = {}): Promise<any> {
  const t = await token();
  if (!t) throw new HttpError(412, "Upstox not logged in today.");
  const r = await fetch(`https://api.upstox.com${path}`, { ...init, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${t}`, ...(init.headers ?? {}) } });
  const text = await r.text();
  if (r.status !== 200) throw new HttpError(502, `Upstox HTTP ${r.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}
async function ltps(keys: string[]): Promise<Record<string, number>> {
  if (!keys.length) return {};
  const d = (await up(`/v3/market-quote/ltp?instrument_key=${enc([...new Set(keys)].join(","))}`)).data ?? {};
  const out: Record<string, number> = {};
  for (const v of Object.values(d) as any[]) if (v?.instrument_token) out[v.instrument_token] = Number(v.last_price);
  return out;
}

async function rules(): Promise<PracticeRules> {
  const s = (await cfg<Record<string, any>>("settings"))?.practice_rules ?? {};
  return { ...PRACTICE_DEFAULTS, ...(s.capital ? { capital: Number(s.capital) } : {}), ...(s.capital_from ? { capital_from: String(s.capital_from) } : {}) };
}
async function todays(date: string): Promise<(PTrade & Record<string, any>)[]> {
  const { data, error } = await db.from("practice_trades").select("*").eq("date", date).order("id");
  if (error) throw new Error(error.message);
  return (data ?? []) as any;
}

/** Update open practice trades with live prices (SL / target / cap / trailing; time exit at 15:15). */
async function tick(now = new Date()) {
  const { date, hhmm } = ist(now);
  const r = await rules();
  const open = (await todays(date)).filter((t) => t.status === "OPEN");
  if (!open.length) return 0;
  const px = await ltps(open.map((t) => t.instrument_key));
  let changed = 0;
  for (const t of open) {
    const ltp = px[t.instrument_key];
    if (ltp == null) continue;
    const res = practiceTick(t, ltp, r);
    const tp = Math.round((ltp - r.slippage) * 100) / 100;
    const exit = res.exit ?? (hhmm >= "15:15" ? { status: "TIME", price: tp, pnl: tradePnl(t, tp, r) } : null);
    const patch: Record<string, unknown> = { high_water: res.high, sl_price: res.sl, last_price: ltp, updated_at: now.toISOString() };
    if (exit) Object.assign(patch, { status: exit.status, exit_price: exit.price, exit_at: now.toISOString(), pnl_rs: exit.pnl, charges: tradeCharges(t, exit.price, r) });
    if (exit || res.sl !== t.sl_price || res.high !== t.high_water || ltp !== t.last_price) { await db.from("practice_trades").update(patch).eq("id", t.id); changed++; }
  }
  return changed;
}

/** All practice trades counted in the paper balance (since capital_from). */
async function accountTrades(r: PracticeRules): Promise<PTrade[]> {
  const { data, error } = await db.from("practice_trades").select("date,status,qty,entry_price,sl_price,target_price,sl_pts,tgt_pts,trail,high_water,pnl_rs,buy_charges")
    .gte("date", r.capital_from);
  if (error) throw new Error(error.message);
  return (data ?? []) as PTrade[];
}

async function state() {
  const now = new Date(), { date } = ist(now), r = await rules();
  const trades = await todays(date);
  const closed = trades.filter((t) => t.status !== "OPEN");
  const realised = closed.reduce((a, t) => a + (t.pnl_rs ?? 0), 0);
  return { date, rules: r, trades, realised: Math.round(realised), account: practiceAccount(await accountTrades(r), r), blocked: null,
    guard: { day: await cfg("guard_day"), lock: await cfg("guard_lock"), limits: await guardCfg() }, underlyings: UNDERLYINGS,
    protect: await protectState() };
}

async function guardCfg() { const p = await protectCfg(), s = (await cfg<Record<string, any>>("settings")) ?? {}; return { ...p, enabled: s.guard_enabled !== false }; }

/** Kill Switch for NSE_FO/BSE_FO. action DISABLE = lock, ENABLE = unlock. Only touches segments that need it. */
async function killSwitch(action: "DISABLE" | "ENABLE", only?: string[]) {
  const st = ((await up("/v2/user/kill-switch")).data ?? []) as { segment: string; segment_status: string; kill_switch_enabled: boolean }[];
  const want = (only ?? ["NSE_FO", "BSE_FO"]).filter((s) => st.some((x) => x.segment === s && x.segment_status === "ACTIVE" && x.kill_switch_enabled === (action === "ENABLE")));
  if (!want.length) return { changed: [] as string[], status: st };
  const res = await up("/v2/user/kill-switch", { method: "POST", body: JSON.stringify(want.map((segment) => ({ segment, action }))) });
  return { changed: want, status: res.data };
}

/** Owner 16 Dec 2026 (fewer messages): before 09:09 the guard's morning note becomes a line in the 09:09 brief; later it's sent. */
async function morningNote(date: string, hhmm: string, text: string) {
  if (hhmm >= "09:09") return telegram(text);
  const n = await cfg<{ date: string; lines: string[] }>("morning_note");
  await setCfg("morning_note", { date, lines: [...(n?.date === date ? n.lines : []), text] });
}

/** Last minute the guard watcher and the Oracle executor stay live (F&O closes 15:45 from 7 Dec 2026; 5-min buffer). */
const GUARD_END = "15:50";

async function tradingNow(now = new Date()) {
  const { date, hhmm } = ist(now);
  const holidays = new Set<string>(((await cfg<{ dates: string[] }>("holidays"))?.dates ?? []));
  return { date, hhmm, trading: wd(date) <= 4 && !holidays.has(date) };
}

async function guard() {
  const now = new Date(), { date, hhmm, trading } = await tradingNow(now);
  // NSE from 7 Dec 2026: non-expiring index options trade until 15:45 (closing auction 15:30–15:40 for shares) → watch until 15:50
  if (!trading || hhmm < "08:45" || hhmm > GUARD_END) return { skipped: "outside market hours" };
  const out: Record<string, unknown> = {};
  try { out.rules_applied = await applyPendingRules(date); } catch (e) { await log("error", `pending rules: ${(e as Error).message}`); }
  const ex = await activeExecutor();
  const online = ex?.last_seen && now.getTime() - Date.parse(ex.last_seen) < 90_000;
  out.executor = ex ? (online ? "online" : "offline") : "not paired";
  if (ex && !online && hhmm >= "09:15") {
    const st = (await cfg<{ date: string; at: number }>("exec_alert")) ?? { date: "", at: 0 };
    if (st.date !== date || now.getTime() - st.at > 30 * 60_000) {
      await telegram(`⚠️ Your nifty-guard server hasn't checked in since ${ex.last_seen ? new Date(ex.last_seen).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false }) : "it was paired"}. Auto-exit is paused — the 1-minute watcher (alerts + kill switch) is covering until it is back.`);
      await setCfg("exec_alert", { date, at: now.getTime() });
    }
  }
  if (hhmm < "09:00") return out;
  if (!(await token())) return { ...out, skipped: "no token" };
  // 1. morning unlock of a previous day's app lock (after Upstox's 12-hour cooling period)
  const lock = await cfg<{ locked_at: string; segments: string[] }>("guard_lock");
  const ml = await monthLock(date);
  if (lock && ml) {
    // monthly lock: stays locked until the next month; remind once a day
    if (ml.notified !== date) {
      await morningNote(date, hhmm, `🔒 F&O stays locked for the rest of ${new Date(date + "T00:00:00Z").toLocaleString("en-IN", { month: "long" })} (${ml.reason === "MONTH_TARGET" ? "monthly target reached 🏆" : "the month fell to its profit floor — profit kept"}). Practice Desk is open. It unlocks on the first trading day of next month.`);
      await setCfg("month_lock", { ...ml, notified: date });
    }
  } else if (lock && ist(new Date(lock.locked_at)).date < date && now.getTime() - Date.parse(lock.locked_at) >= 12 * 3600_000) {
    try {
      const k = await killSwitch("ENABLE", lock.segments);
      await db.from("app_config").delete().eq("key", "guard_lock");
      const c = await protectCfg(), F = (x: number) => x.toLocaleString("en-IN"), j = await journalContext(date), cap = dayCap(j.yday, c);
      const capTxt = cap < c.loss_limit ? `loss cap −₹${F(cap)} (good-day rule: 50% of yesterday's +₹${F(Math.round(j.yday ?? 0))})` : `loss cap −₹${F(cap)}`;
      await morningNote(date, hhmm, `🔓 F&O unlocked for today${k.changed.length ? ` (${k.changed.join(", ")})` : ""}. Today's rules: ${capTxt} · per-trade stop −₹${F(c.trade_stop)} · max ${c.max_trades} trades · from +₹${F(c.target)} profit is protected at ${Math.round(c.floor_pct * 100)}% of the day's best. Month so far ${j.mtd >= 0 ? "+" : "−"}₹${F(Math.abs(Math.round(j.mtd)))} of +₹${F(c.month_target)}${monthFloor(j.mpeak, c) != null ? ` · month floor +₹${F(monthFloor(j.mpeak, c)!)}` : ""}.`);
      await log("info", "Kill switch: morning unlock", { changed: k.changed });
      out.unlocked = k.changed;
    } catch (e) { await log("warn", `Morning unlock failed: ${(e as Error).message}`); out.unlock_error = (e as Error).message; }
  }
  if (hhmm < "09:15") return out;
  // 2. watch today's real P&L — only while the Oracle executor is offline (it does this every 5 s with auto-exit)
  const g = await guardCfg();
  if (g.enabled && !online) {
    let day = await cfg<GuardDay>("guard_day");
    if (!day || day.date !== date) day = { date, alerts: [] };
    const positions = ((await up("/v2/portfolio/short-term-positions")).data ?? []) as Position[];
    const s = guardStep(day, positions, g);
    for (const a of s.alerts) await telegram(guardMessage(a, s.pnl, g, s.openFo));
    if (s.lockNow) {
      try {
        const k = await killSwitch("DISABLE");
        day.locked_by_app = true; day.locked_at = now.toISOString(); day.segments = k.changed;
        if (k.changed.length) await setCfg("guard_lock", { locked_at: now.toISOString(), segments: k.changed, trigger: day.trigger });
        await telegram(`🔒 F&O LOCKED (daily loss cap) at ${hhmm} — no new F&O orders for 12 hours. It unlocks automatically tomorrow morning.`);
        await log("info", "Kill switch: locked", { trigger: day.trigger, pnl: s.pnl, changed: k.changed });
      } catch (e) {
        await telegram(`⚠️ Couldn't lock F&O automatically: ${(e as Error).message.slice(0, 160)}. Please switch on the Kill Switch in the Upstox app.`);
        await log("error", `Kill switch lock failed: ${(e as Error).message}`);
      }
    }
    (day as any).pnl = s.pnl; (day as any).open_fo = s.openFo; (day as any).at = hhmm;
    await setCfg("guard_day", day);
    Object.assign(out, { pnl: s.pnl, open_fo: s.openFo, alerts: s.alerts, locked: day.locked_by_app ?? false });
  }
  // 3. practice backup tick (the page ticks every few seconds while open)
  out.practice_updates = await tick(now);
  // 4. research calls (paper): replay today's 1-minute option candles for every waiting / open call
  try { out.research = await researchTick(now); } catch (e) { await logThrottled("warn", `research tick: ${(e as Error).message}`); }
  // 5. order book snapshot every 5 min while F&O is open (owner 20 Dec 2026: Upstox returns an empty order book by 15:50). READ-ONLY.
  if (hhmm <= "15:45" && Number(hhmm.slice(3)) % 5 === 0) {
    try { out.orders = await saveOrders(date); } catch (e) { await logThrottled("warn", `order snapshot: ${(e as Error).message}`); }
  }
  return out;
}

// --------------------------------------------------------------------------- research calls (paper only; never an order)
/** Finds the Upstox contract for a call: instrument key, symbol, lot size. */
async function researchContract(c: { underlying: string; expiry: string; opt: string; strike: number }) {
  const u = UNDERLYINGS[c.underlying];
  if (!u) return null;
  const list = ((await up(`/v2/option/contract?instrument_key=${enc(u.key)}&expiry_date=${c.expiry}`)).data ?? []) as Record<string, any>[];
  const x = list.find((o) => Number(o.strike_price) === Number(c.strike) && o.instrument_type === c.opt && String(o.expiry).slice(0, 10) === c.expiry);
  return x ? { instrument_key: String(x.instrument_key), symbol: String(x.trading_symbol ?? ""), lot_size: Number(x.lot_size) } : null;
}

/** Contract lookup result for a row: found → WAITING; Upstox says no such contract → REVIEW; lookup failed (e.g. before the
 *  morning Upstox login) → stays WAITING without a key and the guard tick retries it. */
async function researchLookup(c: { underlying: string; expiry: string; opt: string; strike: number }): Promise<Record<string, unknown>> {
  try {
    const k = await researchContract(c);
    return k ? { ...k, status: "WAITING", note: null } : { status: "REVIEW", note: "contract not found on Upstox" };
  } catch (e) {
    return { instrument_key: null, status: "WAITING", note: `contract lookup waiting for Upstox (${(e as Error).message.slice(0, 80)})` };
  }
}

const toBars = (raw: any[][]) => raw.map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +(x[5] ?? 0), oi: +(x[6] ?? 0) }))
  .sort((a, b) => a.t.localeCompare(b.t));

/** All 1-minute candles of `key` from `from` (IST date) to now: past days from trade_candles (fetched once if missing), today live. */
async function researchBars(key: string, symbol: string | null, from: string, now: Date): Promise<Bar[]> {
  const today = ist(now).date;
  const { data: stored } = await db.from("trade_candles").select("date,candles").eq("instrument_token", key).gte("date", from).lt("date", today);
  const have = new Map((stored ?? []).map((r) => [String(r.date), r.candles as Bar[]]));
  const holidays = new Set<string>((await cfg<{ dates: string[] }>("holidays"))?.dates ?? []);
  const missing: string[] = [];
  for (let d = from; d < today; d = new Date(Date.parse(d + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10)) {
    if (wd(d) <= 4 && !holidays.has(d) && !have.has(d)) missing.push(d);
  }
  if (missing.length) {
    const raw = ((await up(`/v3/historical-candle/${enc(key)}/minutes/1/${missing[missing.length - 1]}/${missing[0]}`)).data?.candles ?? []) as any[][];
    const byDay = new Map<string, ReturnType<typeof toBars>>();
    for (const b of toBars(raw)) { const d = ist(new Date(b.t)).date; if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(b); }
    for (const [d, candles] of byDay) {
      await db.from("trade_candles").upsert({ date: d, instrument_token: key, symbol, count: candles.length, candles, fetched_at: new Date().toISOString() });
      have.set(d, candles);
    }
  }
  let todays: Bar[] = [];
  if (from <= today) {
    const raw = ((await up(`/v3/historical-candle/intraday/${enc(key)}/minutes/1`)).data?.candles ?? []) as any[][];
    const candles = toBars(raw).filter((c) => ist(new Date(c.t)).date === today);
    if (candles.length) {
      await db.from("trade_candles").upsert({ date: today, instrument_token: key, symbol, count: candles.length, candles, fetched_at: new Date().toISOString() });
      todays = candles;
    }
  }
  return [...[...have.entries()].sort().flatMap(([, c]) => c), ...todays];
}

/** Re-scores one call from its candles and saves the result; sends the entry alert once. */
async function researchRescore(row: Record<string, any>, now: Date, bars?: Bar[]) {
  if (!row.instrument_key || row.deleted) return null;
  const from = ist(new Date(row.posted_at)).date;
  bars ??= await researchBars(row.instrument_key, row.symbol, from, now);
  const sim = simulateCall({ posted_at: row.posted_at, entry_lo: +row.entry_lo, entry_hi: +row.entry_hi, target: +row.target, sl: +row.sl,
    expiry: String(row.expiry), lot: +row.lot_size, book_at: row.book_at }, bars, now);
  const status = callStatus(sim);
  const patch: Record<string, unknown> = { sim, status, updated_at: now.toISOString() };
  if (sim.entry === "FILLED" && !row.entry_alerted) {
    patch.entry_alerted = true;
    // only a fresh fill is announced; calls replayed from history (listener catch-up) are scored silently
    if (now.getTime() - Date.parse(sim.fill!.at) < 15 * 60_000) await telegram(entryMessage({ underlying: row.underlying, expiry: String(row.expiry), opt: row.opt_type, strike: +row.strike,
      entry_lo: +row.entry_lo, entry_hi: +row.entry_hi, target: +row.target, sl: +row.sl }, sim));
  }
  await db.from("research_calls").update(patch).eq("id", row.id);
  return status;
}

async function researchTick(now = new Date()) {
  const { data } = await db.from("research_calls").select("*").in("status", ["WAITING", "OPEN"]).eq("deleted", false);
  const rows = data ?? [];
  if (!rows.length) return 0;
  const cache = new Map<string, Bar[]>(); // one candle fetch per contract per tick
  for (const row of rows) {
    try {
      if (!row.instrument_key) { // lookup failed earlier (no Upstox login yet): retry now
        const patch = await researchLookup({ underlying: row.underlying, expiry: String(row.expiry), opt: row.opt_type, strike: Number(row.strike) });
        const { data: upd } = await db.from("research_calls").update({ ...patch, updated_at: now.toISOString() }).eq("id", row.id).select("*").single();
        if (!upd?.instrument_key) continue;
        Object.assign(row, upd);
      }
      const k = `${row.instrument_key}|${ist(new Date(row.posted_at)).date}`;
      if (!cache.has(k)) cache.set(k, await researchBars(row.instrument_key, row.symbol, ist(new Date(row.posted_at)).date, now));
      await researchRescore(row, now, cache.get(k));
    } catch (e) { await logThrottled("warn", `research call ${row.id}: ${(e as Error).message}`); }
  }
  return rows.length;
}

/** Messages from the Oracle listener: new | edit | delete | ping. Idempotent (the listener re-sends recent messages on restart). */
async function researchIn(body: Record<string, any>) {
  const { data: ok } = await db.rpc("srv_exec_check", { p_id: body.id, p_secret: body.secret });
  if (!ok) throw new HttpError(401, "listener not paired");
  const event = String(body.event ?? "");
  const now = new Date();
  if (event === "ping") { await setCfg("research_listener", { last_seen: now.toISOString(), version: String(body.version ?? "").slice(0, 20), channel: String(body.channel ?? "").slice(0, 80) }); return { ok: true }; }
  const msgId = Number(body.msg_id);
  if (!Number.isSafeInteger(msgId)) throw new HttpError(400, "bad msg_id");
  const { data: prev } = await db.from("research_msgs").select("*").eq("msg_id", msgId).maybeSingle();

  if (event === "delete") {
    if (!prev) return { ok: true, known: false };
    await db.from("research_msgs").update({ deleted_at: now.toISOString() }).eq("msg_id", msgId);
    if (prev.call_id) await db.from("research_calls").update({ deleted: true, note: "deleted by the channel (kept for accuracy)", updated_at: now.toISOString() }).eq("id", prev.call_id);
    await log("info", `research: message ${msgId} deleted by the channel`);
    return { ok: true };
  }
  if (event !== "new" && event !== "edit") throw new HttpError(400, "bad event");
  const text = String(body.text ?? "").slice(0, 4000);
  const postedAt = new Date(String(body.date));
  if (!text || isNaN(postedAt.getTime())) throw new HttpError(400, "bad message");
  if (prev && prev.text === text) return { ok: true, unchanged: true };

  const p = parseResearch(text);
  const edits = prev ? [...(prev.edits ?? []), { at: now.toISOString(), text: prev.text }] : [];
  await db.from("research_msgs").upsert({ msg_id: msgId, posted_at: postedAt.toISOString(), text, kind: p.kind, why: p.kind === "OTHER" ? p.why : null,
    edits, call_id: prev?.call_id ?? null });

  if (p.kind === "CALL") {
    const c = p as RCall;
    // owner (8 Dec 2026): track only calls received live from the tracking start; older ones (listener catch-up) are stored, not traded
    const since = (await cfg<{ at: string }>("research_since"))?.at;
    if (since && postedAt.getTime() < Date.parse(since) && !prev?.call_id) return { ok: true, skipped: "before tracking start" };
    const base = { msg_id: msgId, posted_at: postedAt.toISOString(), side: c.side, underlying: c.underlying, expiry: c.expiry, opt_type: c.opt,
      strike: c.strike, entry_lo: c.entry_lo, entry_hi: c.entry_hi, target: c.target, sl: c.sl, est_pct: c.est_pct, edited: !!prev, updated_at: now.toISOString() };
    let extra: Record<string, unknown> = {};
    if (c.side !== "BUY") extra = { status: "REVIEW", note: "Sell calls are not paper-traded" };
    else {
      extra = await researchLookup(c);
    }
    const { data: row, error } = await db.from("research_calls").upsert({ ...base, ...extra }, { onConflict: "msg_id" }).select("*").single();
    if (error) throw new Error(error.message);
    await db.from("research_msgs").update({ call_id: row.id }).eq("msg_id", msgId);
    if (prev) await log("info", `research: call ${row.id} was EDITED by the channel`, { before: prev.text, after: text });
    if (row.status === "WAITING") { try { await researchRescore(row, now); } catch { /* the guard tick retries */ } }
    return { ok: true, call_id: row.id, status: row.status };
  }
  if (p.kind === "BOOK") {
    // link to the latest call on the same contract posted before this message
    const { data: calls } = await db.from("research_calls").select("*").eq("underlying", p.underlying).eq("expiry", p.expiry).eq("opt_type", p.opt)
      .eq("strike", p.strike).lte("posted_at", postedAt.toISOString()).order("posted_at", { ascending: false }).limit(1);
    const row = calls?.[0];
    if (!row) { await log("warn", `research: Book Profit for ${contractId(p)} has no matching call`); return { ok: true, linked: false }; }
    if (row.book_msg_id && row.book_msg_id !== msgId) return { ok: true, linked: row.id, note: "call already had a Book Profit" };
    const { data: upd } = await db.from("research_calls").update({ book_msg_id: msgId, book_at: postedAt.toISOString(), book_price: p.price, book_pct: p.pct, updated_at: now.toISOString() })
      .eq("id", row.id).select("*").single();
    await db.from("research_msgs").update({ call_id: row.id }).eq("msg_id", msgId);
    if (upd && ["OPEN", "CLOSED"].includes(upd.status)) { try { await researchRescore(upd, now); } catch { /* retried */ } }
    return { ok: true, linked: row.id };
  }
  return { ok: true, kind: "OTHER" };
}

// --------------------------------------------------------------------------- trade journal (15:50 IST)
const isLastTradingDayOfMonth = async (date: string) => {
  const holidays = new Set<string>(((await cfg<{ dates: string[] }>("holidays"))?.dates ?? []));
  for (let t = Date.parse(date + "T00:00:00Z") + 86400_000; ; t += 86400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (d.slice(0, 7) !== date.slice(0, 7)) return true;
    if (wd(d) <= 4 && !holidays.has(d)) return false;
  }
};
async function journal(force = false) {
  const { date, trading } = await tradingNow();
  if (!trading && !force) return { skipped: "not a trading day" };
  const positions = ((await up("/v2/portfolio/short-term-positions")).data ?? []) as (UpPos & Record<string, any>)[];
  // index options only (owner 11 Dec 2026): the day's P&L that feeds the rules (yesterday's profit, month numbers) is NSE/BSE F&O
  const foPnl = Math.round(positions.filter((p) => isFo(String(p.instrument_token))).reduce((a, p) => a + (Number(p.pnl) || 0), 0));
  const pnl = foPnl;
  const f = await cfg<{ date: string; fills: Fill[] }>("up_fills");
  const trades = f?.date === date ? buildTrades(f.fills) : [];
  const day = await cfg<UpDay>("protect_up"), d = day?.date === date ? day : null, lock = await cfg<{ trigger?: string; locked_at: string }>("guard_lock");
  const lockedToday = lock && ist(new Date(lock.locked_at)).date === date;
  const row = { date, pnl, fo_pnl: foPnl, peak: Math.max(d?.peak ?? 0, pnl), trades: f?.date === date ? countTrades(f.fills) : (d?.trades ?? null),
    cap: d?.cap ?? null, lock_reason: lockedToday ? (lock!.trigger ?? "LOCK") : null, alerts: d?.alerts ?? [] };
  const { error } = await db.from("real_days").upsert(row);
  if (error) throw new Error(error.message);
  await db.from("real_trades").delete().eq("date", date);
  if (trades.length) {
    const ins = await db.from("real_trades").insert(trades.map((t) => ({ date, ...t })));
    if (ins.error) throw new Error(ins.error.message);
  }
  let orders = 0;
  try { orders = await saveOrders(date); } catch (e) { await log("warn", `order book not saved: ${(e as Error).message}`); }
  // coach (owner 6 Dec 2026): 1-min candles of every F&O instrument traded today, for max profit shown / max loss suffered
  const traded = new Map<string, string | null>();
  for (const t of trades) traded.set(t.instrument_token, t.symbol);
  for (const p of positions) if (isFo(String(p.instrument_token)) && (Number(p.day_buy_quantity) || Number(p.day_sell_quantity) || Number(p.quantity)))
    if (!traded.has(String(p.instrument_token))) traded.set(String(p.instrument_token), p.trading_symbol ?? p.tradingsymbol ?? null);
  let candles = 0;
  try { candles = await saveTradeCandles(date, traded); } catch (e) { await log("warn", `trade candles not saved: ${(e as Error).message}`); }
  // coach phase 2 (owner 20 Dec 2026): best / worst open P&L per trade + revenge / cut-winner flags
  try { await saveCoach(date, date); } catch (e) { await log("warn", `coach facts not saved: ${(e as Error).message}`); }
  await log("info", `journal ${date}: ${pnl >= 0 ? "+" : ""}${pnl}, ${trades.length} trades, ${orders} orders, ${candles} candle sets`, { row, trades: trades.length, orders, candles });
  // shadow plans (owner 10 Dec 2026): results only, shown in Reports → Shadow
  try { await saveShadow(date, date); } catch (e) { await log("warn", `shadow plans not saved: ${(e as Error).message}`); }
  // owner 16 Dec 2026: the day report goes out inside the 16:00 evening message (api post_market), so only save it here
  let report: string | null = null;
  try { report = await buildReport(date); await setCfg("day_report", { date, text: report }); } catch (e) { await log("error", `day report failed: ${(e as Error).message}`); }
  // last trading day of the month: the monthly report (with the 50% invest reminder)
  let month: string | null = null;
  if (await isLastTradingDayOfMonth(date)) {
    try { month = await sendMonthReport(date.slice(0, 7)); } catch (e) { await log("error", `month report failed: ${(e as Error).message}`); }
  }
  return { date, row, trades: trades.length, report_saved: Boolean(report), month_report_sent: Boolean(month) };
}

/** Coach facts for the real trades of [from, to]: mfe_rs / mae_rs from saved candles, and flags. Reads saved data only. */
async function saveCoach(from: string, to: string): Promise<{ trades: number; with_candles: number }> {
  const { data, error } = await db.from("real_trades").select("id,date,seq,side,qty,entry_at,exit_at,entry_price,pnl,status,instrument_token").gte("date", from).lte("date", to).order("date").order("seq");
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as (CTrade & { id: number; instrument_token: string })[];
  let withC = 0;
  for (const t of rows) {
    const { data: tc } = await db.from("trade_candles").select("candles").eq("date", t.date).eq("instrument_token", t.instrument_token).maybeSingle();
    const x = excursion(t, (tc?.candles as any[]) ?? null);
    if (x) { t.mfe_rs = x.mfe; t.mae_rs = x.mae; withC++; } else { t.mfe_rs = null; t.mae_rs = null; }
  }
  const byDay = new Map<string, typeof rows>();
  for (const t of rows) byDay.set(t.date, [...(byDay.get(t.date) ?? []), t]);
  for (const day of byDay.values()) {
    const f = tradeFlags(day);
    for (const t of day) {
      const r = await db.from("real_trades").update({ mfe_rs: t.mfe_rs, mae_rs: t.mae_rs, flags: f.get(t.seq) ?? [] }).eq("id", t.id);
      if (r.error) throw new Error(r.error.message);
    }
  }
  return { trades: rows.length, with_candles: withC };
}

/** Shadow plans A/B/C for the real trades of [from, to] (per 1 lot, after close). Reads saved trades + candles only. */
async function saveShadow(from: string, to: string): Promise<{ trades: number; ok: number }> {
  const { data: trades, error } = await db.from("real_trades").select("*").gte("date", from).lte("date", to).order("date").order("seq");
  if (error) throw new Error(error.message);
  const rows = [];
  for (const t of (trades ?? []) as RealTrade[]) {
    const { data: tc } = await db.from("trade_candles").select("candles").eq("date", t.date).eq("instrument_token", t.instrument_token).maybeSingle();
    rows.push({ ...shadowRow(t, (tc?.candles as any[]) ?? null), computed_at: new Date().toISOString() });
  }
  const del = await db.from("trade_shadow").delete().gte("date", from).lte("date", to);
  if (del.error) throw new Error(del.error.message);
  if (rows.length) { const ins = await db.from("trade_shadow").insert(rows); if (ins.error) throw new Error(ins.error.message); }
  return { trades: rows.length, ok: rows.filter((r) => r.status === "OK").length };
}

/** Coach data: the whole session's 1-min candles of each traded instrument (read-only market data). */
async function saveTradeCandles(date: string, traded: Map<string, string | null>): Promise<number> {
  let n = 0;
  for (const [key, symbol] of traded) {
    try {
      const raw = ((await up(`/v3/historical-candle/intraday/${enc(key)}/minutes/1`)).data?.candles ?? []) as any[][];
      const candles = raw.map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +(x[5] ?? 0), oi: +(x[6] ?? 0) }))
        .filter((c) => ist(new Date(c.t)).date === date).sort((a, b) => a.t.localeCompare(b.t));
      if (!candles.length) continue;
      const r = await db.from("trade_candles").upsert({ date, instrument_token: key, symbol, count: candles.length, candles, fetched_at: new Date().toISOString() });
      if (r.error) throw new Error(r.error.message);
      n++;
    } catch (e) { await log("warn", `candles for ${symbol ?? key}: ${(e as Error).message}`); }
  }
  return n;
}

/** Coach data: today's Upstox order book (READ-ONLY GETs), with the full history of stop-loss orders. */
async function saveOrders(date: string): Promise<number> {
  const resp = await up("/v2/order/retrieve-all");
  const list = (resp.data ?? []) as Record<string, any>[];
  // Diagnostic (7 Dec 2026: 3 trades but an empty order book at 15:40): record what Upstox returned. Read-only; no tokens in the reply.
  if (!list.length) await log("warn", `order book empty for ${date}: status=${String(resp.status ?? "")} keys=${Object.keys(resp ?? {}).join(",")} data=${JSON.stringify(resp.data ?? null).slice(0, 120)}`);
  const rows = [];
  for (const o of list) {
    const isSl = /^SL/.test(String(o.order_type ?? ""));
    const history = isSl ? ((await up(`/v2/order/history?order_id=${enc(String(o.order_id))}`)).data ?? []).map((h: any) => ({
      at: h.order_timestamp ?? h.exchange_timestamp ?? null, status: h.status, price: h.price, trigger_price: h.trigger_price, qty: h.quantity })) : null;
    rows.push({ date, order_id: String(o.order_id), placed_at: o.order_timestamp ?? null, symbol: o.trading_symbol ?? o.tradingsymbol ?? null,
      instrument_token: o.instrument_token ?? null, txn: o.transaction_type ?? null, order_type: o.order_type ?? null, product: o.product ?? null,
      qty: Number(o.quantity) || null, filled_qty: Number(o.filled_quantity) || 0, price: Number(o.price) || null, trigger_price: Number(o.trigger_price) || null,
      avg_price: Number(o.average_price) || null, status: o.status ?? null, status_message: o.status_message ?? null, tag: o.tag ?? null, history });
  }
  if (rows.length) { const r = await db.from("real_orders").upsert(rows); if (r.error) throw new Error(r.error.message); }
  return rows.length;
}

/** End-of-day report: 1) real Upstox (journal), 2) paper strategies, 3) Practice Desk. Sent (manual "report" action). */
async function sendReport(date: string): Promise<string> {
  const text = await buildReport(date);
  await telegram(text);
  return text;
}
/** Paper setups beside Trend Rider, one row per trading day. */
async function paperSetups(from: string, to: string): Promise<{ name: string; rows: any[] }[]> {
  return await Promise.all([["Range breakout", "paper_breakout"], ["DD Nifty", "paper_dd"]].map(async ([name, table]) => {
    const { data } = await db.from(table).select("date,status,reason,side,entry_time,exit_time,pnl_rs").gte("date", from).lte("date", to).order("date");
    return { name, rows: ((data ?? []) as any[]).map((x) => ({ ...x, pnl_rs: x.pnl_rs == null ? null : Number(x.pnl_rs) })) };
  }));
}
async function buildReport(date: string): Promise<string> {
  const c = await protectCfg(), m0 = date.slice(0, 7) + "-01";
  const [{ data: day }, { data: trades }, { data: monthRows }, { data: trToday }] = await Promise.all([
    db.from("real_days").select("*").eq("date", date).maybeSingle(),
    db.from("real_trades").select("*").eq("date", date).order("seq"),
    db.from("real_days").select("date,pnl").gte("date", m0).lte("date", date).order("date"),
    db.from("signals").select("status,pnl_rs,side,date").eq("date", date),
  ]);
  const settings = (await cfg<Record<string, any>>("settings")) ?? {};
  const paperFrom = [m0, String(settings.paper_start ?? m0)].sort().pop()!;
  const { data: trMonth } = await db.from("signals").select("status,pnl_rs,side,date").gte("date", paperFrom).lte("date", date);
  const { data: sigRows } = await db.from("signal_alerts").select("date,kind,dir,time,status,pts,opt_pnl,sent,practice_only").gte("date", m0).lte("date", date).order("time");
  const setups = (await paperSetups(m0, date)).map(({ name, rows }) => ({ name, today: rows.find((x) => x.date === date) ?? null, month: rows }));
  const ms = monthStats(((monthRows ?? []) as { pnl: number }[]).map((r) => Number(r.pnl)));
  const r = await rules(), prac = await todays(date), sigNote = await cfg<SigNote & { date: string }>("sigdesk_day");
  const text = dayReport(date,
    { day: day ? { ...day, alerts: day.alerts ?? [] } as any : null, trades: (trades ?? []) as any,
      month: { total: ms.mtd, target: c.month_target, floor: monthFloor(ms.peak, c), lock: (await monthLock(date))?.reason ?? null } },
    { today: (trToday ?? []) as any, month: (trMonth ?? []) as any,
      sigToday: ((sigRows ?? []) as any[]).filter((x) => x.date === date), sigMonth: (sigRows ?? []) as any,
      sigNote: sigNote?.date === date ? sigNote : null, setups },
    { rows: prac as any, balance: practiceAccount(await accountTrades(r), r).balance });
  try {
    const m0 = date.slice(0, 7) + "-01";
    const { data: mt } = await db.from("real_trades").select("date,seq,side,qty,entry_at,exit_at,entry_price,pnl,status,mfe_rs,mae_rs,flags").gte("date", m0).lte("date", date);
    const all = (mt ?? []) as CTrade[];
    const { data: pm } = await db.from("practice_trades").select("pnl_rs").gte("date", m0).lte("date", date).not("pnl_rs", "is", null);
    return `${text}\n\n${coachBlock(all.filter((t) => t.date === date), all, ((pm ?? []) as { pnl_rs: number }[]).map((x) => Number(x.pnl_rs))).join("\n")}`;
  } catch (e) { await log("warn", `coach block: ${(e as Error).message}`); }
  return text;
}

/** Monthly report for "YYYY-MM": real (journal), Trend Rider paper, Practice Desk, and the 50% to invest. */
async function sendMonthReport(month: string): Promise<string> {
  const c = await protectCfg(), from = month + "-01";
  const next = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)).toISOString().slice(0, 10); // 1st of next month
  const settings = (await cfg<Record<string, any>>("settings")) ?? {};
  const paperFrom = [from, String(settings.paper_start ?? from)].sort().pop()!;
  const [{ data: days }, { data: trades }, { data: prac }, { data: paper }, { data: sig }, setups] = await Promise.all([
    db.from("real_days").select("date,pnl,peak,trades,lock_reason,alerts").gte("date", from).lt("date", next).order("date"),
    db.from("real_trades").select("date,seq,entry_at,pnl,status").gte("date", from).lt("date", next),
    db.from("practice_trades").select("status,pnl_rs,entry_at,exit_at").gte("date", from).lt("date", next),
    db.from("signals").select("status,pnl_rs").gte("date", paperFrom).lt("date", next),
    db.from("signal_alerts").select("kind,dir,time,status,pts,opt_pnl").gte("date", from).lt("date", next),
    paperSetups(from, new Date(Date.parse(next) - 86_400_000).toISOString().slice(0, 10)),
  ]);
  const ms = monthStats(((days ?? []) as { pnl: number }[]).map((r) => Number(r.pnl)));
  const text = monthReport(month, (days ?? []) as any, (trades ?? []) as any, (prac ?? []) as any, (paper ?? []) as any,
    { target: c.month_target, floor: monthFloor(ms.peak, c), lock: (await monthLock(month + "-01"))?.reason ?? null, capital: Number(settings.guard_capital ?? 50000) }, (sig ?? []) as any, setups);
  await telegram(text);
  await log("info", `month report ${month}`, { total: ms.mtd });
  return text;
}

// --------------------------------------------------------------------------- Level 2: Oracle executor (Upstox)
async function activeExecutor(): Promise<{ id: string; last_seen: string | null } | null> {
  const { data } = await db.rpc("srv_exec_list");
  return ((data ?? []) as any[]).find((x) => x.paired) ?? null;
}
async function protectCfg(): Promise<ProtectCfg> {
  const s = (await cfg<Record<string, any>>("settings")) ?? {}, d = PROTECT_DEFAULTS, capital = Number(s.guard_capital ?? 50000);
  return { loss_limit: Number(s.guard_loss ?? d.loss_limit), target: Number(s.guard_target ?? d.target), floor: Number(s.protect_floor ?? d.floor),
    floor_pct: Number(s.guard_floor_pct ?? d.floor_pct), trade_stop: Number(s.guard_trade_stop ?? d.trade_stop), max_trades: Number(s.guard_max_trades ?? d.max_trades),
    good_day: Number(s.guard_good_day ?? d.good_day), good_pct: Number(s.guard_good_pct ?? d.good_pct), cap_min: Number(s.guard_cap_min ?? d.cap_min),
    // monthly numbers follow trading capital (owner: "sticking to 10%"): target 30%, floor starts at 14%, minimum kept 10%
    month_target: Number(s.guard_month_target ?? Math.round(0.30 * capital)), mfloor_start: Number(s.guard_mfloor_start ?? Math.round(0.14 * capital)),
    mfloor_min: Number(s.guard_mfloor_min ?? Math.round(0.10 * capital)), mfloor_pct: Number(s.guard_mfloor_pct ?? d.mfloor_pct) };
}
/** Journal facts before `date`: yesterday's P&L (last journal day) and this month's closed days. */
async function journalContext(date: string) {
  const { data: prev } = await db.from("real_days").select("date,pnl").lt("date", date).order("date", { ascending: false }).limit(1);
  const { data: month } = await db.from("real_days").select("date,pnl").gte("date", date.slice(0, 7) + "-01").lt("date", date).order("date");
  const m = monthStats(((month ?? []) as { pnl: number }[]).map((r) => Number(r.pnl)));
  return { yday: prev?.[0] ? Number(prev[0].pnl) : null, mtd: m.mtd, mpeak: m.peak, days: (month ?? []).length };
}
type MonthLockState = { month: string; reason: string; at: string; notified?: string };
async function monthLock(date: string): Promise<MonthLockState | null> {
  const m = await cfg<MonthLockState>("month_lock");
  return m && m.month === date.slice(0, 7) ? m : null;
}
/** A fresh Upstox day: today's loss cap (good-day rule), month so far, and the month lock if one is active. */
async function newUpDay(date: string, positions: UpPos[], cfgP: ProtectCfg): Promise<UpDay> {
  const j = await journalContext(date), ml = await monthLock(date);
  const day: UpDay = { date, alerts: [], mode: "NORMAL", yday: j.yday, cap: dayCap(j.yday, cfgP), mtd: j.mtd, mpeak: j.mpeak };
  if (ml) {
    day.mode = "LOCKED"; day.month_lock = ml.reason as UpDay["month_lock"];
    day.allowed = Object.fromEntries(positions.filter((p) => isFo(p.instrument_token) && Number(p.quantity) !== 0).map((p) => [p.instrument_token, Math.abs(Number(p.quantity))]));
  }
  return day;
}
async function protectState() {
  const { data } = await db.rpc("srv_exec_list");
  return { executors: data ?? [], up: await cfg("protect_up") };
}

/** Executor sync (every 5 s): record heartbeat, decide, return tokens + actions. */
async function execSync(body: Record<string, any>) {
  const { data: ok } = await db.rpc("srv_exec_auth", { p_id: body.id, p_secret: body.secret });
  if (!ok) throw new HttpError(401, "executor not paired");
  const now = new Date(), { date, hhmm, trading } = await tradingNow(now);
  const live = trading && hhmm >= "09:00" && hhmm <= GUARD_END;
  if (!live) return { idle: true, interval_ms: 60_000 };
  const cfgP = await protectCfg();
  const out: Record<string, any> = { idle: false, interval_ms: 5_000, actions: { upstox: [], dhan: [] }, tokens: {} };
  const tok = await token();
  if (tok) out.tokens.upstox = tok;
  // Dhan was removed from the app on 1 Dec 2026 (owner: Dhan is now investing-only, F&O off): no Dhan token or actions are sent.

  // results of earlier actions
  for (const r of (body.results ?? []) as { broker: string; type: string; ok: boolean; detail?: string }[]) {
    await log(r.ok ? "info" : "error", `executor ${r.broker} ${r.type}: ${r.ok ? "ok" : "FAILED"} ${r.detail ?? ""}`.trim());
    if (r.broker === "upstox" && !r.ok) await telegram(`⚠️ Upstox ${r.type} failed: ${(r.detail ?? "").slice(0, 160)}. Please exit your F&O positions manually now.`);
  }

  // Upstox
  if (tok && Array.isArray(body.upstox_positions)) {
    const positions = body.upstox_positions as UpPos[];
    let day = await cfg<UpDay>("protect_up");
    if (!day || day.date !== date) day = await newUpDay(date, positions, cfgP);
    const cfgDay = { ...cfgP, loss_limit: day.cap ?? cfgP.loss_limit }; // good-day rule
    // trade count from today's fills, sent by executor ≥ 1.2.0 (older versions: the max-trades rule waits for the update)
    const fills = Array.isArray(body.upstox_fills) ? body.upstox_fills as Fill[] : null;
    if (fills && fills.length !== (day.nfills ?? 0)) {
      await setCfg("up_fills", { date, fills }); day.nfills = fills.length; // for the journal
      // coach phase 2: nudge after a losing close; flag a quick or bigger re-entry. Alerts only.
      try {
        const n = nudges(buildTrades(fills).map((t) => ({ ...t, date })), ((day as any).nudge ?? { closed: [], opened: [] }) as NudgeState);
        for (const m of n.messages) await telegram(m);
        (day as any).nudge = n.state;
      } catch (e) { await log("warn", `coach nudge: ${(e as Error).message}`); }
    }
    const hadMonthLock = day.month_lock;
    const s = upstoxDecide(day, positions, cfgDay, fills ? countTrades(fills) : undefined);
    for (const a of s.alerts) await telegram(protectMessage("Upstox", a, s.pnl, cfgDay, a === "MONTH_FLOOR" ? day.mpeak ?? 0 : day.peak ?? 0));
    if (day.month_lock && !hadMonthLock) await setCfg("month_lock", { month: date.slice(0, 7), reason: day.month_lock, at: now.toISOString() });
    out.actions.upstox = s.actions;
    if (s.lockNow) {
      try {
        const k = await killSwitch("DISABLE");
        day.mode = "LOCKED"; day.allowed = {}; // flat now: anything opened later is an override and gets closed
        const trigger = day.month_lock ?? (day.alerts.includes("LOSS") ? "LOSS" : day.alerts.includes("FLOOR") ? "FLOOR" : "MAX_TRADES");
        await setCfg("guard_lock", { locked_at: now.toISOString(), segments: k.changed.length ? k.changed : ["NSE_FO", "BSE_FO"], trigger });
        await telegram(day.month_lock ? `🔒 Upstox F&O LOCKED at ${hhmm} for the rest of the month — it unlocks on the first trading day of next month.`
          : `🔒 Upstox F&O LOCKED at ${hhmm} — no new F&O orders for 12 hours. Unlocks automatically next trading morning.`);
        await log("info", "Kill switch: locked by executor flow", { pnl: s.pnl, changed: k.changed });
      } catch (e) { await log("error", `Kill switch lock failed: ${(e as Error).message}`); }
    }
    day.at = hhmm;
    await setCfg("protect_up", day);
    await setCfg("guard_day", { date, alerts: day.alerts, pnl: s.pnl, at: hhmm, locked_by_app: day.mode === "LOCKED", open_fo: s.openFo, mode: day.mode,
      peak: day.peak ?? 0, floor: day.mode === "TARGET_PROTECT" ? floorFor(day.peak ?? 0, cfgP) : null, trades: day.trades ?? 0,
      cap: cfgDay.loss_limit, yday: day.yday ?? null, mtd: day.mtd ?? null, month_lock: day.month_lock ?? null,
      mbest: day.mpeak ?? 0, mfloor: monthFloor(day.mpeak ?? 0, cfgP) });
  } else if (body.upstox_error) await logThrottled("warn", `executor upstox: ${String(body.upstox_error).slice(0, 200)}`);
  return out;
}

// --------------------------------------------------------------------------- Settings → My rules (asymmetric: tighten now, loosen next month)
type Pending = { from: string; changes: Record<string, number>; at: string };
async function rulesState() {
  const c = await protectCfg(), s = (await cfg<Record<string, any>>("settings")) ?? {};
  const current: Record<string, number> = { guard_loss: c.loss_limit, guard_trade_stop: c.trade_stop, guard_max_trades: c.max_trades, guard_target: c.target,
    guard_floor_pct: c.floor_pct, guard_month_target: c.month_target, guard_capital: Number(s.guard_capital ?? 50000) };
  return { current, pending: await cfg<Pending>("rules_pending"), spec: RULES,
    fixed: { floor: c.floor, good_day: c.good_day, good_pct: c.good_pct, cap_min: c.cap_min, mfloor_start: c.mfloor_start, mfloor_min: c.mfloor_min, mfloor_pct: c.mfloor_pct },
    telegram: Boolean(env("TELEGRAM_BOT_TOKEN") && env("TELEGRAM_CHAT_ID")) };
}
async function rulesSet(changes: Record<string, unknown>) {
  const now = new Date(), { date } = ist(now), st = await rulesState();
  const sp = splitChanges(st.current, changes ?? {});
  if (sp.errors.length) throw new HttpError(400, sp.errors.join("; "));
  const lines: string[] = [];
  if (Object.keys(sp.now).length) {
    const settings = (await cfg<Record<string, any>>("settings")) ?? {};
    await setCfg("settings", { ...settings, ...sp.now });
    for (const [k, v] of Object.entries(sp.now)) lines.push(`${RULES.find((r) => r.key === k)!.label}: ${fmtRule(k, st.current[k])} → ${fmtRule(k, v)} (now)`);
    if (sp.now.guard_loss != null) { // today's cap tightens at once
      const day = await cfg<UpDay>("protect_up");
      if (day?.date === date) { day.cap = Math.min(day.cap ?? Infinity, dayCap(day.yday ?? null, await protectCfg())); await setCfg("protect_up", day); }
    }
  }
  const prev = st.pending, p: Record<string, number> = { ...(prev?.changes ?? {}) };
  for (const k of sp.cancel) if (k in p) { delete p[k]; lines.push(`${RULES.find((r) => r.key === k)!.label}: pending change cancelled`); }
  const from = nextMonthStart(date);
  for (const [k, v] of Object.entries(sp.later)) { p[k] = v; lines.push(`${RULES.find((r) => r.key === k)!.label}: ${fmtRule(k, st.current[k])} → ${fmtRule(k, v)} from ${from}`); }
  if (Object.keys(p).length) await setCfg("rules_pending", { from, changes: p, at: now.toISOString() });
  else await db.from("app_config").delete().eq("key", "rules_pending");
  if (lines.length) {
    await telegram(`⚙️ Rules changed from Settings:\n${lines.map((l) => `• ${l}`).join("\n")}\nTightening applies at once; loosening waits for the 1st of next month.`);
    await log("info", "rules changed", { now: sp.now, later: sp.later, cancel: sp.cancel });
  }
  return rulesState();
}
/** On the first trading day on/after the pending date, the waiting (looser) rules become the rules. */
async function applyPendingRules(date: string): Promise<string[] | null> {
  const p = await cfg<Pending>("rules_pending");
  if (!p || date < p.from) return null;
  const settings = (await cfg<Record<string, any>>("settings")) ?? {}, before = await rulesState();
  await setCfg("settings", { ...settings, ...p.changes });
  await db.from("app_config").delete().eq("key", "rules_pending");
  const lines = Object.entries(p.changes).map(([k, v]) => `${RULES.find((r) => r.key === k)?.label ?? k}: ${fmtRule(k, before.current[k])} → ${fmtRule(k, v)}`);
  await telegram(`⚙️ New rules from today:\n${lines.map((l) => `• ${l}`).join("\n")}`);
  await log("info", "pending rules applied", p);
  return lines;
}

// --------------------------------------------------------------------------- data health (owner, 2 Dec 2026)
// Alerts: database ≥ 250 MB · month heading past 350,000 function calls · +20 MB in a week. Quarterly report on the first Saturday
// of Mar / Jun / Sep / Dec (with that month's rules review). Free tier: 500 MB database, 500,000 function calls a month.
const MB = (b: number) => `${(b / 1e6).toFixed(1)} MB`;
async function health(forceReport = false) {
  const { data: h, error } = await db.rpc("srv_data_health");
  if (error) throw new Error(error.message);
  const { date } = ist(), month = date.slice(0, 7), day = Number(date.slice(8, 10));
  const usage = ((h.usage ?? []) as { date: string; trader_calls: number; cron_calls: number; db_bytes: number | null }[]);
  const calls = (u: { trader_calls: number; cron_calls: number }) => (u.trader_calls ?? 0) + (u.cron_calls ?? 0);
  const mrows = usage.filter((u) => u.date.startsWith(month)), mtd = mrows.reduce((a, u) => a + calls(u), 0);
  const dim = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
  const counted = mrows.length, proj = counted ? Math.round((mtd / counted) * dim) : 0;
  const flags = (await cfg<Record<string, string>>("health_flags")) ?? {}, alerts: string[] = [];
  if (h.db_bytes >= 250e6 && flags.db !== month) { alerts.push(`🗄️ Database is ${MB(h.db_bytes)} — half of the free 500 MB. Time to review what we keep.`); flags.db = month; }
  if (counted >= 5 && proj > 350_000 && flags.calls !== month) { alerts.push(`⚡ Function calls are heading for ~${proj.toLocaleString("en-IN")} this month (free limit 500,000).`); flags.calls = month; }
  const weekAgo = usage.find((u) => u.date === new Date(Date.parse(date + "T00:00:00Z") - 7 * 86400_000).toISOString().slice(0, 10));
  if (weekAgo?.db_bytes && h.db_bytes - weekAgo.db_bytes > 20e6 && flags.growth !== date) {
    alerts.push(`📈 Database grew ${MB(h.db_bytes - weekAgo.db_bytes)} in a week (now ${MB(h.db_bytes)}) — something may be writing too much.`); flags.growth = date;
  }
  for (const a of alerts) await telegram(a);
  if (alerts.length) await setCfg("health_flags", flags);
  const quarterly = [3, 6, 9, 12].includes(+month.slice(5, 7)) && day <= 7 && wd(date) === 5;
  if (!quarterly && !forceReport) return { alerts: alerts.length, mtd, proj };
  // the report
  const sized = usage.filter((u) => u.db_bytes), first = sized[0], spanDays = first ? Math.max(1, (Date.parse(date) - Date.parse(first.date)) / 86400_000) : 0;
  const perYear = first && spanDays >= 30 ? ((h.db_bytes - (first.db_bytes ?? h.db_bytes)) / spanDays) * 365 : null;
  const last90 = usage.filter((u) => u.date >= new Date(Date.parse(date + "T00:00:00Z") - 90 * 86400_000).toISOString().slice(0, 10));
  const perDay = last90.length ? Math.round(last90.reduce((a, u) => a + calls(u), 0) / last90.length) : 0;
  const top = ((h.tables ?? []) as { name: string; bytes: number; rows: number }[]).slice(0, 6).map((t) => `${t.name} ${t.bytes >= 1e6 ? MB(t.bytes) : `${Math.round(t.bytes / 1e3)} kB`} (${t.rows.toLocaleString("en-IN")} rows)`);
  const nextQ = [3, 6, 9, 12].find((m) => m > +month.slice(5, 7)) ?? 3;
  const text = [`🗄️ DATA HEALTH · ${date}${forceReport && !quarterly ? " (baseline)" : ""}`,
    `Database ${MB(h.db_bytes)} of 500 MB (${((h.db_bytes / 500e6) * 100).toFixed(1)}%)${perYear != null ? ` · growing ~${MB(perYear)}/year → full in ~${Math.max(1, Math.round((500e6 - h.db_bytes) / Math.max(perYear, 1)))} years` : " · growth: measured from the next report"}`,
    `Function calls: ${counted ? `this month ${mtd.toLocaleString("en-IN")} in ${counted} day${counted === 1 ? "" : "s"} → ~${proj.toLocaleString("en-IN")} of 500,000 (${Math.round((proj / 500_000) * 100)}%)` : "counting starts today"}${perDay ? ` · ~${perDay.toLocaleString("en-IN")}/day lately` : ""}`,
    `Biggest tables: ${top.join(" · ")}`,
    `Cleanup (weekly, automatic): scheduler history ${Number(h.cron_rows).toLocaleString("en-IN")} rows (7 days kept) · app log ${h.log_days ?? 0} days (90 kept, errors 180)`,
    `💾 Backup: Data & Logs → Download backup (.zip) — journal, practice trades, alerts, rules.`,
    `Next review: first Saturday of ${new Date(Date.UTC(2000, nextQ - 1, 1)).toLocaleString("en-IN", { month: "long", timeZone: "UTC" })}.`].join("\n");
  await telegram(text);
  return { alerts: alerts.length, report: text };
}

async function requireOwner(req: Request) {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data, error } = await db.auth.getUser(jwt);
  if (error || !data.user) throw new HttpError(401, "Not signed in.");
  const { data: ok } = await db.rpc("srv_is_owner", { uid: data.user.id });
  if (!ok) throw new HttpError(403, "Not allowed.");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  const action = String(body.action ?? "");
  // usage counter for the free-tier check (one tiny upsert; never blocks or breaks the request)
  const bump = db.rpc("srv_usage_bump").then(() => {}, () => {});
  try { (globalThis as any).EdgeRuntime?.waitUntil?.(bump); } catch { /* not on the edge runtime */ }
  try {
    const cron = req.headers.get("x-cron-secret");
    if (cron !== null) {
      const { data: ok } = await db.rpc("srv_check_cron_secret", { p_secret: cron });
      if (!ok) throw new HttpError(401, "Bad scheduler secret.");
      if (action === "guard") return json(await guard());
      if (action === "journal") return json(await journal(Boolean(body.force)));
      if (action === "coach") return json(await saveCoach(String(body.from ?? ist().date), String(body.to ?? body.from ?? ist().date)));
      if (action === "shadow") return json(await saveShadow(String(body.from ?? ist().date), String(body.to ?? body.from ?? ist().date)));
      if (action === "report") return json({ text: await sendReport(String(body.date ?? ist().date)) });
      if (action === "month_report") return json({ text: await sendMonthReport(String(body.month ?? ist().date.slice(0, 7))) });
      if (action === "health") return json(await health(Boolean(body.report)));
      throw new HttpError(400, `unknown scheduled action ${action}`);
    }
    if (action === "exec_hello") {
      const ok = /^[0-9a-f-]{36}$/.test(String(body.id)) && /^[0-9a-f]{64}$/.test(String(body.secret_sha)) && /^[A-Z0-9]{6}$/.test(String(body.code));
      if (!ok) throw new HttpError(400, "bad hello");
      const { data, error } = await db.rpc("srv_exec_hello", { p_id: body.id, p_secret_sha: body.secret_sha, p_code: body.code,
        p_ip: String(body.ip ?? "").slice(0, 45), p_version: String(body.version ?? "").slice(0, 20) });
      if (error) throw new Error(error.message);
      if (data === "pending") {
        const seen = (await cfg<{ id: string }>("exec_hello_seen"))?.id;
        if (seen !== body.id) { await setCfg("exec_hello_seen", { id: body.id }); await telegram(`🖥️ Server ${String(body.ip ?? "")} asks to pair (code ${body.code}). Approve it on the dashboard → Settings → Broker connection.`); }
      }
      return json({ status: data });
    }
    if (action === "exec_sync") return json(await execSync(body));
    if (action === "research_in") return json(await researchIn(body));
    await requireOwner(req);
    switch (action) {
      case "exec_approve": { const { data } = await db.rpc("srv_exec_approve", { p_id: body.id }); await log("info", "executor approved", { id: body.id }); return json({ ok: data, state: await state() }); }
      case "exec_revoke": { const { data } = await db.rpc("srv_exec_revoke", { p_id: body.id }); await log("info", "executor revoked", { id: body.id }); return json({ ok: data, state: await state() }); }
      case "feed_url": {
        // One-time websocket link for Upstox's live market feed; the browser connects to Upstox directly (no token leaves the server).
        const r = await up("/v3/feed/market-data-feed/authorize");
        const url = r.data?.authorized_redirect_uri ?? r.data?.authorizedRedirectUri;
        if (!url) throw new HttpError(502, "Upstox did not return a feed link");
        return json({ url });
      }
      case "chart": {
        // 1-minute candles: today (intraday) + the previous `days` sessions, oldest first.
        const key = String(body.key ?? "NSE_INDEX|Nifty 50");
        if (!/^(NSE|BSE)_(INDEX|FO)\|[A-Za-z0-9 &%.-]{1,40}$/.test(key)) throw new HttpError(400, "bad instrument");
        const days = Math.min(5, Math.max(1, Math.floor(Number(body.days ?? 2))));
        const norm = (rows: any[][] = []) => rows.map((c) => ({ t: String(c[0]), o: +c[1], h: +c[2], l: +c[3], c: +c[4] }));
        const today = ist().date, from = new Date(Date.parse(today + "T00:00:00Z") - 10 * 86400_000).toISOString().slice(0, 10);
        const yday = new Date(Date.parse(today + "T00:00:00Z") - 86400_000).toISOString().slice(0, 10);
        const [hist, intra] = await Promise.all([
          up(`/v3/historical-candle/${enc(key)}/minutes/1/${yday}/${from}`).catch(() => ({ data: { candles: [] } })),
          up(`/v3/historical-candle/intraday/${enc(key)}/minutes/1`).catch(() => ({ data: { candles: [] } })),
        ]);
        const past = norm(hist.data?.candles), now = norm(intra.data?.candles);
        const dates = [...new Set(past.map((c) => c.t.slice(0, 10)))].sort().slice(-days);
        const all = [...past.filter((c) => dates.includes(c.t.slice(0, 10))), ...now].sort((a, b) => a.t.localeCompare(b.t));
        return json({ key, candles: all.filter((c, i) => i === 0 || c.t !== all[i - 1].t) });
      }
      case "rules": return json(await rulesState());
      case "rules_set": return json(await rulesSet(body.changes ?? {}));
      case "rules_cancel": {
        const p = await cfg<Pending>("rules_pending");
        if (p) { await db.from("app_config").delete().eq("key", "rules_pending"); await telegram("⚙️ Waiting rule changes cancelled from Settings — current rules stay."); await log("info", "pending rules cancelled", p); }
        return json(await rulesState());
      }
      case "telegram_test": {
        const ok = await sendTelegram(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), "✅ Test message from Nifty Desk — Telegram alerts are reaching you.", null);
        return json({ ok });
      }
      case "underlyings": return json(UNDERLYINGS);
      case "expiries": {
        const u = UNDERLYINGS[String(body.u)]; if (!u) throw new HttpError(400, "unknown underlying");
        const c = ((await up(`/v2/option/contract?instrument_key=${enc(u.key)}`)).data ?? []) as any[];
        const today = ist().date;
        const ex = [...new Set(c.map((x) => String(x.expiry).slice(0, 10)))].filter((e) => e >= today).sort().slice(0, 6);
        return json({ expiries: ex, lot_size: Number(c.find((x) => String(x.expiry).startsWith(ex[0]))?.lot_size ?? 0) });
      }
      case "chain": {
        const u = UNDERLYINGS[String(body.u)]; if (!u) throw new HttpError(400, "unknown underlying");
        const rows = ((await up(`/v2/option/chain?instrument_key=${enc(u.key)}&expiry_date=${String(body.expiry)}`)).data ?? []) as any[];
        const spot = Number(rows[0]?.underlying_spot_price ?? 0);
        const near = rows.map((r) => ({ strike: Number(r.strike_price),
          ce: { key: r.call_options?.instrument_key, ltp: r.call_options?.market_data?.ltp, cp: r.call_options?.market_data?.close_price ?? null },
          pe: { key: r.put_options?.instrument_key, ltp: r.put_options?.market_data?.ltp, cp: r.put_options?.market_data?.close_price ?? null } }))
          .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot)).slice(0, 15).sort((a, b) => a.strike - b.strike);
        await tick();
        return json({ spot, rows: near, state: await state() });
      }
      case "state": await tick(); return json(await state());
      case "tick": await tick(); return json(await state());
      case "place": {
        const u = UNDERLYINGS[String(body.u)]; if (!u) throw new HttpError(400, "unknown underlying");
        const lots = Math.floor(Number(body.lots)), sl = Number(body.sl_pts), tgt = Number(body.tgt_pts);
        if (!(lots >= 1 && lots <= 100)) throw new HttpError(400, "lots must be 1–100");
        if (!(sl >= 0) || !(tgt >= 0)) throw new HttpError(400, "stop-loss / target must be 0 (none) or more");
        const c = ((await up(`/v2/option/contract?instrument_key=${enc(u.key)}`)).data ?? []) as any[];
        const con = c.find((x) => x.instrument_key === body.key);
        if (!con) throw new HttpError(400, "contract not found");
        const r = await rules(), now = new Date(), { date, hhmm } = ist(now);
        if (hhmm < "09:15" || hhmm >= "15:15") throw new HttpError(400, "practice trades only 09:15–15:15");
        const qty = lots * Number(con.lot_size);
        const px = await ltps([con.instrument_key, u.key]), ltp = px[con.instrument_key];
        if (!ltp) throw new HttpError(502, "no live price for this option");
        const entry = Math.round((ltp + r.slippage) * 100) / 100, buyCharges = legCharges(entry * qty, "BUY").total;
        const gate = practiceGate(await accountTrades(r), entry * qty, r, buyCharges);
        if (gate) throw new HttpError(409, gate);
        const row = { date, underlying: String(body.u), instrument_key: con.instrument_key, symbol: con.trading_symbol, side: con.instrument_type,
          strike: Number(con.strike_price), expiry: String(con.expiry).slice(0, 10), lots, lot_size: Number(con.lot_size), qty, entry_at: now.toISOString(),
          entry_price: entry, sl_pts: sl, tgt_pts: tgt, sl_price: sl > 0 ? Math.round((entry - sl) * 100) / 100 : 0, target_price: tgt > 0 ? Math.round((entry + tgt) * 100) / 100 : 0,
          trail: Boolean(body.trail) && sl > 0, high_water: entry, last_price: ltp, status: "OPEN", buy_charges: buyCharges,
          // coach: why this trade (optional) + where the underlying was
          tag_reason: ["SIGNAL", "LEVEL", "VIEW"].includes(body.tag_reason) ? body.tag_reason : null,
          tag_conf: [1, 2, 3].includes(Number(body.tag_conf)) ? Number(body.tag_conf) : null, spot_at_entry: px[u.key] ?? null };
        const { error } = await db.from("practice_trades").insert(row);
        if (error) throw new Error(error.message);
        return json(await state());
      }
      case "close": {
        const { data: t } = await db.from("practice_trades").select("*").eq("id", Number(body.id)).eq("status", "OPEN").maybeSingle();
        if (!t) throw new HttpError(404, "no open practice trade with that id");
        const r = await rules(), ltp = (await ltps([t.instrument_key]))[t.instrument_key];
        if (!ltp) throw new HttpError(502, "no live price");
        const price = Math.round((ltp - r.slippage) * 100) / 100;
        await db.from("practice_trades").update({ status: "MANUAL", exit_price: price, exit_at: new Date().toISOString(), last_price: ltp,
          pnl_rs: tradePnl(t, price, r), charges: tradeCharges(t, price, r), updated_at: new Date().toISOString() }).eq("id", t.id);
        return json(await state());
      }
      case "close_all": {
        const r = await rules(), { date } = ist(), open = (await todays(date)).filter((t) => t.status === "OPEN");
        const px = await ltps(open.map((t) => t.instrument_key)), now = new Date().toISOString();
        for (const t of open) {
          const ltp = px[t.instrument_key]; if (!ltp) continue;
          const price = Math.round((ltp - r.slippage) * 100) / 100;
          await db.from("practice_trades").update({ status: "MANUAL", exit_price: price, exit_at: now, last_price: ltp,
            pnl_rs: tradePnl(t, price, r), charges: tradeCharges(t, price, r), updated_at: now }).eq("id", t.id);
        }
        return json(await state());
      }
      case "modify": {
        // edit SL / target of an open practice trade (0 = none). SL must be below and target above the live price.
        const { data: t } = await db.from("practice_trades").select("*").eq("id", Number(body.id)).eq("status", "OPEN").maybeSingle();
        if (!t) throw new HttpError(404, "no open practice trade with that id");
        const ltp = (await ltps([t.instrument_key]))[t.instrument_key] ?? Number(t.last_price);
        const sl = Math.round(Number(body.sl_price ?? 0) * 100) / 100, tg = Math.round(Number(body.target_price ?? 0) * 100) / 100;
        if (!(sl >= 0) || !(tg >= 0)) throw new HttpError(400, "prices must be 0 (none) or more");
        if (sl > 0 && sl >= ltp) throw new HttpError(400, `stop-loss must be below the live price ₹${ltp}`);
        if (tg > 0 && tg <= ltp) throw new HttpError(400, `target must be above the live price ₹${ltp}`);
        // sl_pts / tgt_pts switch the rule on and set the trailing step; keep the old step when there was one
        const slPts = sl > 0 ? (Number(t.sl_pts) > 0 ? Number(t.sl_pts) : Math.max(0.05, Math.round(Math.abs(t.entry_price - sl) * 100) / 100)) : 0;
        const tgPts = tg > 0 ? Math.max(0.05, Math.round(Math.abs(tg - t.entry_price) * 100) / 100) : 0;
        const next = { sl_price: sl, target_price: tg, trail: Boolean(body.trail) && sl > 0 };
        await db.from("practice_trades").update({ ...next, sl_pts: slPts, tgt_pts: tgPts, last_price: ltp, updated_at: new Date().toISOString() }).eq("id", t.id);
        const prev = { sl_price: Number(t.sl_price), target_price: Number(t.target_price), trail: Boolean(t.trail) };
        if (JSON.stringify(prev) !== JSON.stringify(next)) { // coach: keep every manual change
          const ev = await db.from("practice_events").insert({ trade_id: t.id, kind: "MODIFY", ltp, old: prev, new: next });
          if (ev.error) await log("warn", `practice event not saved: ${ev.error.message}`);
        }
        return json(await state());
      }
      default: throw new HttpError(400, `unknown action ${action}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    await log("error", `${action} failed: ${(e as Error).message}`);
    return json({ error: (e as Error).message }, 500);
  }
});
