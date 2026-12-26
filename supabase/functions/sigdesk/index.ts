// Edge Function `sigdesk` — Signal Desk live alerts (rules in _shared/signals.ts; owner-approved filters, 1 Dec 2026).
// Alerts only — never places an order. Auth: scheduler secret.
//  scan — 1 minute after each 15-min close: Nifty 15-min setups (PDH/PDL breakout; candlestick patterns removed 26 Dec 2026), WITH the 09:20
//         morning bias, signal candle closing 10:00–13:45, max 5 Telegram alerts a day. Real account locked → "practice only".
//  eod  — 15:33 IST: save the "why no signal" note (09:20 bias + blocked setups) for the day report, then paper-track today's alerts (index +30 / −20, else 15:15; ATM option 1 lot, ₹60 costs).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { computeLevels } from "../_shared/levels.ts";
import { sendTelegram } from "../_shared/notify.ts";
import { alertText, dayNote, liveFilter, morningBias, scanSignals, SIG, type Signal, trackIndex, trackOption } from "../_shared/signals.ts";
import { candleDate, candleSlot } from "../_shared/time.ts";

const NIFTY = "NSE_INDEX|Nifty 50", COST = 60;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const ist = (d = new Date()) => { const t = new Date(d.getTime() + 330 * 60_000); return { date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`, hhmm: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}` }; };
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const wd = (d: string) => (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7;

function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}
const db = admin();
async function cfg<T = any>(key: string): Promise<T | null> { const { data } = await db.from("app_config").select("value").eq("key", key).maybeSingle(); return (data?.value as T) ?? null; }
async function log(level: string, message: string, data: Record<string, unknown> = {}) { try { await db.from("logs").insert({ job: "sigdesk", level, message, data }); } catch { /* never break */ } }
async function telegram(text: string) { const app = await cfg<{ dashboard_url?: string }>("app"); await sendTelegram(Deno.env.get("TELEGRAM_BOT_TOKEN"), Deno.env.get("TELEGRAM_CHAT_ID"), text, app?.dashboard_url); }

async function up(token: string, path: string): Promise<any> {
  for (let a = 0; a < 3; a++) {
    if (a) await new Promise((r) => setTimeout(r, 1200 * a));
    const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } });
    if (r.status === 200) return await r.json();
    if (r.status !== 429 && r.status < 500) throw new Error(`Upstox HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
  }
  throw new Error("Upstox retry limit");
}
const toCandles = (raw: any[][] | undefined): Candle[] => (raw ?? []).map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4] })).sort((a, b) => a.t.localeCompare(b.t));
/** Nifty 1-min: the last ~10 calendar days (warm-up for the 15-min EMAs) + today's completed minutes. */
async function niftyRecent(token: string, today: string): Promise<Candle[]> {
  const hist = toCandles((await up(token, `/v3/historical-candle/${enc(NIFTY)}/minutes/1/${addDays(today, -1)}/${addDays(today, -12)}`)).data?.candles);
  const intra = toCandles((await up(token, `/v3/historical-candle/intraday/${enc(NIFTY)}/minutes/1`)).data?.candles).filter((c) => candleDate(c.t) === today);
  const seen = new Set<string>(), all: Candle[] = [];
  for (const c of [...hist, ...intra]) if (!seen.has(c.t)) { seen.add(c.t); all.push(c); }
  return all.sort((a, b) => a.t.localeCompare(b.t));
}
function prevLevels(c1: Candle[], today: string) {
  const days = [...new Set(c1.map((c) => candleDate(c.t)))].sort().filter((d) => d < today);
  const prev = c1.filter((c) => candleDate(c.t) === days[days.length - 1]);
  return prev.length ? computeLevels({ h: Math.max(...prev.map((x) => x.h)), l: Math.min(...prev.map((x) => x.l)), c: prev[prev.length - 1].c }, 20) : null;
}

async function scan() {
  const now = new Date(), { date, hhmm } = ist(now);
  const holidays = new Set<string>(((await cfg<{ dates: string[] }>("holidays"))?.dates ?? []));
  if (wd(date) > 4 || holidays.has(date)) return { skipped: "not a trading day" };
  if (hhmm < "10:00" || hhmm > "14:05") return { skipped: "outside 10:00–14:00" };
  const { data: token } = await db.rpc("srv_get_token");
  if (!token) return { skipped: "no Upstox token" };
  // only completed 15-min candles: drop the minutes of the candle still forming
  const mins = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)), barStart = 555 + Math.floor((mins - 555) / 15) * 15;
  const cut = `${pad(Math.floor(barStart / 60))}:${pad(barStart % 60)}`;
  const c1 = (await niftyRecent(token as string, date)).filter((c) => candleDate(c.t) !== date || candleSlot(c.t) < cut);
  const lv = prevLevels(c1, date);
  if (!lv) return { skipped: "no previous session data" };
  const mb = morningBias(c1.filter((c) => candleDate(c.t) === date), lv).bias;
  const sigs = liveFilter(scanSignals(c1, new Set([date])), mb);
  const { data: existing } = await db.from("signal_alerts").select("time,setup,dir,sent").eq("date", date);
  const have = new Set((existing ?? []).map((r: any) => `${r.time}|${r.setup}|${r.dir}`));
  let sentToday = (existing ?? []).filter((r: any) => r.sent).length;
  const fresh = sigs.filter((s) => !have.has(`${s.time}|${s.setup}|${s.dir}`));
  if (!fresh.length) return { date, morning: mb, signals: sigs.length, new: 0 };
  // practice-only when the real account is locked today (daily or monthly lock)
  const pu = await cfg<{ date: string; mode: string }>("protect_up"), lock = await cfg<{ locked_at: string }>("guard_lock");
  const practice = (pu?.date === date && pu.mode === "LOCKED") || Boolean(lock && ist(new Date(lock.locked_at)).date === date) || Boolean(await monthLocked(date));
  const inst = await cfg<{ trade_expiry: string; lot_size: number; for_date: string }>("instruments");
  const record = await liveRecord();
  const out = [];
  for (const s of fresh) {
    const type = s.dir === "LONG" ? "CE" : "PE", strike = Math.round(s.close / 50) * 50;
    let key: string | null = null, ltp: number | null = null;
    try {
      if (inst?.trade_expiry) {
        const rows = ((await up(token as string, `/v2/option/chain?instrument_key=${enc(NIFTY)}&expiry_date=${inst.trade_expiry}`)).data ?? []) as any[];
        const r = rows.find((x) => Number(x.strike_price) === strike), leg = type === "CE" ? r?.call_options : r?.put_options;
        key = leg?.instrument_key ?? null; ltp = leg?.market_data?.ltp != null ? Number(leg.market_data.ltp) : null;
      }
    } catch (e) { await log("warn", `option lookup failed: ${(e as Error).message}`); }
    const send = sentToday < SIG.maxPerDay;
    const row = { date, time: s.time, setup: s.setup, kind: s.kind, dir: s.dir, close: s.close, level: s.level, level_price: s.level_price, invalid: s.invalid,
      morning: mb, practice_only: practice, sent: send, strike, option_key: key, option_type: type, option_ltp: ltp, lot_size: inst?.lot_size ?? null };
    const ins = await db.from("signal_alerts").insert(row);
    if (ins.error) { await log("error", `insert failed: ${ins.error.message}`); continue; }
    if (send) { await telegram(alertText(s, { strike, type, ltp, practice, record: record[s.setup] })); sentToday++; }
    out.push({ ...row, telegram: send });
  }
  await log("info", `scan ${date} ${hhmm}: ${out.length} new alert(s)`, { morning: mb, alerts: out });
  return { date, morning: mb, new: out.length, alerts: out };
}
async function monthLocked(date: string) { const m = await cfg<{ month: string }>("month_lock"); return m?.month === date.slice(0, 7); }
/** "live 55% of 20" per setup once 10+ alerts are closed, else the backtest figure (filled in by alertText). */
async function liveRecord(): Promise<Record<string, string | undefined>> {
  const { data } = await db.from("signal_alerts").select("setup,status").in("status", ["HIT", "MISS", "TIME"]);
  const out: Record<string, string | undefined> = {};
  for (const setup of ["PDHL"]) {
    const r = (data ?? []).filter((x: any) => x.setup === setup);
    if (r.length >= 10) out[setup] = `live ${Math.round((r.filter((x: any) => x.status === "HIT").length / r.length) * 100)}% of ${r.length}`;
  }
  return out;
}

async function saveDayNote(token: string, date: string) {
  const c1 = await niftyRecent(token, date), lv = prevLevels(c1, date);
  if (!lv || !c1.some((c) => candleDate(c.t) === date)) return null;
  const mb = morningBias(c1.filter((c) => candleDate(c.t) === date), lv).bias;
  const note = dayNote(date, scanSignals(c1, new Set([date])), mb);
  await db.from("app_config").upsert({ key: "sigdesk_day", value: note, updated_at: new Date().toISOString() });
  await log("info", `day note ${date}: bias ${mb ?? "none"}, ${note.blocked.length} blocked`, note as any);
  return note;
}

async function eod(dateArg?: string) {
  const date = dateArg ?? ist().date;
  const { data: token } = await db.rpc("srv_get_token");
  if (!token) return { skipped: "no Upstox token" };
  // "why no signal" for the day report (owner 6 Dec 2026): 09:20 bias + every setup the live filter blocked
  let note = null;
  try { note = await saveDayNote(token as string, date); } catch (e) { await log("warn", `day note failed: ${(e as Error).message}`); }
  const { data: rows } = await db.from("signal_alerts").select("*").eq("date", date);
  if (!rows?.length) return { date, tracked: 0, note };
  const idx = toCandles((await up(token as string, `/v3/historical-candle/intraday/${enc(NIFTY)}/minutes/1`)).data?.candles).filter((c) => candleDate(c.t) === date);
  const out = [];
  for (const r of rows as any[]) {
    const s: Signal = { setup: r.setup, kind: r.kind, dir: r.dir, date, time: r.time, close: Number(r.close), level: r.level, level_price: Number(r.level_price), invalid: Number(r.invalid) };
    const t = trackIndex(idx, s);
    let opt: { entry: number; exit: number } | null = null;
    if (r.option_key) {
      try { opt = trackOption(toCandles((await up(token as string, `/v3/historical-candle/intraday/${enc(r.option_key)}/minutes/1`)).data?.candles).filter((c) => candleDate(c.t) === date), s, t.exit_time); }
      catch (e) { await log("warn", `option candles failed ${r.option_key}: ${(e as Error).message}`); }
    }
    const patch = { status: t.status, pts: t.pts, exit_time: t.exit_time, opt_entry: opt?.entry ?? null, opt_exit: opt?.exit ?? null,
      opt_pnl: opt && r.lot_size ? Math.round((opt.exit - opt.entry) * Number(r.lot_size) - COST) : null };
    await db.from("signal_alerts").update(patch).eq("id", r.id);
    out.push({ id: r.id, ...patch });
  }
  await log("info", `eod ${date}: tracked ${out.length} alert(s)`, { out });
  return { date, tracked: out.length, out };
}

Deno.serve(async (req) => {
  const { data: ok } = await db.rpc("srv_check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!ok) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  try {
    if (body.action === "scan") return json(await scan());
    if (body.action === "eod") return json(await eod(body.date ? String(body.date) : undefined));
    return json({ error: `unknown action ${body.action}` }, 400);
  } catch (e) {
    await log("error", `${body.action} failed: ${(e as Error).message}`);
    return json({ error: (e as Error).message }, 500);
  }
});
