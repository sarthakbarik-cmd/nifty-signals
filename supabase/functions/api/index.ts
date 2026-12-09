// Edge Function `api` — scheduled jobs + owner dashboard actions. SIGNALS ONLY: no order code.
//
// Auth (verify_jwt is off; this function checks itself):
//   • pg_cron:   header x-cron-secret == the random secret in Vault  -> premarket_check, daily_levels
//   • dashboard: Authorization: Bearer <owner's Supabase JWT>        -> every action below
//
// Actions: premarket_check | daily_levels | request_token | test_telegram | login_url | backfill {from,to}
//          | premarket_report (08:45) | token_reminder (09:05) | preopen (09:09) | post_market (16:00)  — owner 9 Dec 2026
//          | refresh_premarket | today_candles | status   (Phase 4 scan/tracking live in the `paper` function)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { buildChartSvg } from "../_shared/chart.ts";
import { fetchParticipantOi, fiiLines, type PartRow } from "../_shared/fii.ts";
import * as jobs from "../_shared/jobs.ts";
import type { ExpiryCache } from "../_shared/levels.ts";
import { BADGE, dayLabel, dayShort, eveningReport, type LevelsWithOi } from "../_shared/messages.ts";
import { type Move, type Ohlc, planMessage, postMarket, premarketReport, preopenMessage, scoreDay, SECTORS, type Sector, VIX_KEY } from "../_shared/briefs.ts";
import { fetchGift } from "../_shared/gift.ts";
import { maxOiStrikes, selectExpiries } from "../_shared/levels.ts";
import { sendTelegram, sendTelegramPhoto } from "../_shared/notify.ts";
import { svgToPng } from "../_shared/render.ts";
import { SupabaseStore } from "../_shared/store.ts";
import { addDays, candleSlot, istParts, isTradingDay, nextTradingDay, prevTradingDay, todayIst, weekday } from "../_shared/time.ts";
import { startTokenRequest, type TokenRequestState } from "../_shared/tokenflow.ts";
import { buildAuthorizeUrl, NIFTY_INDEX_KEY, UpstoxAuthError, UpstoxClient, UpstoxError } from "../_shared/upstox.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const env = (k: string) => Deno.env.get(k) ?? undefined;
const telegram = (text: string) => sendTelegram(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), text);

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function settingsBand(store: SupabaseStore): Promise<number> {
  return Number((await store.settings()).no_trade_band ?? 20);
}

async function cprCfg(store: SupabaseStore) {
  const s = await store.settings();
  return { narrow: Number(s.cpr_narrow_pct ?? 0.25), wide: Number(s.cpr_wide_pct ?? 0.5) };
}

const fmt0 = (x: number) => Math.round(x).toLocaleString("en-IN");

/** 09:20 message: plain-language plan + chart (previous day's candles, today's levels, now line). */
async function sendMorning(store: SupabaseStore, today: string, lv: LevelsWithOi, price: number, inst: ExpiryCache | null, prefix = "", suffix = "") {
  const plan = planMessage(today, lv, price, inst, await cprCfg(store));
  const bias = plan.bias;
  const joined = suffix ? `${plan.text}\n\n${suffix}` : plan.text;
  const split = Boolean(suffix) && (prefix + joined).length > 1024; // keep the plan as the chart caption
  const text = split ? plan.text : joined;
  const { svg } = buildChartSvg({
    title: `NIFTY plan · ${dayLabel(today)}`,
    subtitle: `Candles: ${dayLabel(lv.based_on)} (15-min)  ·  Levels for ${dayLabel(today)}  ·  Nifty ${fmt0(price)} at 09:20`,
    badge: { text: BADGE[bias], tone: bias }, candles: await store.getIntraday(lv.based_on, "15m"),
    levels: lv, prevName: dayShort(lv.based_on), now: { price },
  });
  const png = await svgToPng(svg);
  const app = await store.app();
  await sendTelegramPhoto(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), prefix + text, png, app.dashboard_url);
  if (split) await telegram(suffix);
  return { chart: Boolean(png), chars: (prefix + text).length, fii_separate: split };
}

/** 15:45 message: data check + next trading day's levels + chart (today's candles, next day's levels). */
async function sendEvening(store: SupabaseStore, report: Parameters<typeof eveningReport>[0], next: string | null,
  lv: LevelsWithOi | null, holidays: Set<string>, prefix = "") {
  const text = prefix + eveningReport(report, next, lv, holidays, await cprCfg(store));
  let png: Uint8Array | null = null;
  if (next && lv) {
    const { svg } = buildChartSvg({
      title: `NIFTY · ${dayLabel(report.date)} close`,
      subtitle: `Candles: ${dayLabel(report.date)} (15-min)  ·  Levels for ${dayLabel(next)}`,
      badge: { text: `Plan for ${dayLabel(next)}`, tone: "info" }, candles: await store.getIntraday(report.date, "15m"),
      levels: lv, prevName: dayShort(report.date), now: null,
    });
    png = await svgToPng(svg);
  }
  const app = await store.app();
  await sendTelegramPhoto(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), text, png, app.dashboard_url);
  return { chart: Boolean(png), chars: text.length };
}

/** Samples of every daily brief (16:00, 08:45, 09:09, 09:20), marked TEST, from the latest stored data. */
async function testTelegram(store: SupabaseStore): Promise<Record<string, unknown>> {
  const today = todayIst();
  const lv = await store.getLevelsFull({ onOrBefore: today });
  if (!lv) throw new HttpError(412, "No levels stored yet.");
  const briefs = await testBriefs(store);
  const inst = await store.getConfig<ExpiryCache>("instruments");
  const price = lv.oi_spot ?? lv.PDC;
  const morning = await sendMorning(store, lv.date, lv, price, inst?.for_date === lv.date ? inst : null, "🧪 TEST (sample of the 09:20 message)\n\n");
  return { levels_date: lv.date, morning, ...briefs };
}

/** Ask Upstox to send an approval request to the owner's phone (Upstox app + WhatsApp). */
async function requestToken(store: SupabaseStore, by: TokenRequestState["by"]) {
  return await startTokenRequest(store, env("UPSTOX_API_KEY"), env("UPSTOX_API_SECRET"), by);
}

/** 08:45 IST on trading days: send the approval request so the token is ready before 09:20. */
async function scheduledTokenRequest(store: SupabaseStore): Promise<Record<string, unknown>> {
  const today = todayIst();
  const holidays = await jobs.resolveHolidays(new UpstoxClient(null), store, today);
  if (!isTradingDay(today, holidays)) return { skipped: "not a trading day" };
  const app = await store.app();
  try {
    const r = await requestToken(store, "schedule");
    if (r.sent) await telegram(`📲 Good morning! Approve the Upstox request on your phone (Upstox app or WhatsApp) to start today's signals.\nOr log in on the dashboard: ${app.dashboard_url ?? ""}`);
    return r;
  } catch (e) {
    await store.log("token_request", "error", (e as Error).message);
    await telegram(`⚠️ Couldn't send the Upstox approval request: ${(e as Error).message.slice(0, 200)}\nPlease log in on the dashboard: ${app.dashboard_url ?? ""}`);
    return { sent: false, reason: (e as Error).message };
  }
}

/** FII block for the 09:20 message (context only). Uses stored rows, else NSE's file; never throws. */
async function fiiContext(store: SupabaseStore, day: string, holidays: Set<string>): Promise<string> {
  const load = async (d: string): Promise<PartRow | null> => {
    const { data } = await store.db.from("participant_oi").select("*").eq("date", d).eq("client_type", "FII").maybeSingle();
    if (data) return data as PartRow;
    const rows = await fetchParticipantOi(d);
    if (!rows) return null;
    await store.db.from("participant_oi").upsert(Object.entries(rows).map(([client_type, r]) => ({ date: d, client_type, ...r })));
    return rows.FII;
  };
  try {
    const cur = await load(day);
    if (!cur) return `🏦 FII data for ${dayLabel(day)} not available today.`;
    const prevDay = prevTradingDay(day, holidays);
    const prev = await load(prevDay).catch(() => null);
    return fiiLines(day, cur, prev ? prevDay : null, prev);
  } catch (e) {
    await store.log("fii", "warn", `FII data not added: ${(e as Error).message}`);
    return `🏦 FII data not available today.`;
  }
}

// --------------------------------------------------------------------------- scheduled jobs
async function premarketCheck(store: SupabaseStore): Promise<Record<string, unknown>> {
  const app = await store.app();
  const client = new UpstoxClient(await store.getValidToken());
  const today = todayIst();
  const holidays = await jobs.resolveHolidays(client, store, today);
  if (!isTradingDay(today, holidays)) {
    await store.log("premarket_check", "info", `${today} is not a trading day; skipped`);
    return { skipped: "not a trading day" };
  }
  const [ok, detail] = await jobs.checkToken(client, store);
  await store.log("premarket_check", ok ? "info" : "warn", `Token check: ${detail}`);
  if (!ok) {
    let resent = false;
    try { resent = (await requestToken(store, "reminder")).sent; } catch (e) { await store.log("token_request", "warn", (e as Error).message); }
    await telegram(resent
      ? `⏰ Upstox is not approved yet, so today's plan can't run. I've sent the approval request to your phone again (Upstox app / WhatsApp).\nOr log in on the dashboard: ${app.dashboard_url ?? ""}`
      : `⏰ Upstox not logged in (${detail}). Log in before signals can run:\n${app.dashboard_url ?? ""}`);
    return { token: false, detail, resent };
  }
  const res = await jobs.runPremarket(client, store, today, holidays, await settingsBand(store));
  await sendMorning(store, today, res, res.oi_spot, res.instruments); // FII block moved to the 08:45 pre-market report (9 Dec 2026)
  return { token: true, maxCallOI: res.maxCallOI, maxPutOI: res.maxPutOI, trade_expiry: res.instruments.trade_expiry, lot_size: res.instruments.lot_size };
}

async function dailyLevels(store: SupabaseStore): Promise<Record<string, unknown>> {
  const app = await store.app();
  const token = await store.getValidToken();
  const client = new UpstoxClient(token);
  const today = todayIst();
  const holidays = await jobs.resolveHolidays(client, store, today);
  if (!isTradingDay(today, holidays)) {
    await store.log("daily_levels", "info", `${today} is not a trading day; skipped`);
    return { skipped: "not a trading day" };
  }
  if (!token) {
    await store.log("daily_levels", "error", "No valid Upstox token; candles not stored");
    await telegram(`❌ Today's candles and tomorrow's levels NOT done: Upstox not logged in. Log in, then fetch ${today} on the Data tab:\n${app.dashboard_url ?? ""}`);
    return { token: false };
  }
  const report = await jobs.runEod(client, store, today, holidays, await settingsBand(store));
  // 9 Dec 2026: quiet when all is well — the 16:00 post-market report carries tomorrow's levels. Problems still alert now.
  if (report.status !== "ok" || !report.levels) await sendEvening(store, report, report.levels_for ?? null, report.levels ?? null, holidays);
  else await store.log("daily_levels", "info", `${today}: data ok, levels for ${report.levels_for} saved (summary at 16:00)`);
  return { status: report.status, counts: report.counts, levels_for: report.levels_for };
}

// --------------------------------------------------------------------------- daily briefs (owner 9 Dec 2026)
const NIFTY = NIFTY_INDEX_KEY;
const toMove = (q?: { last: number; chg: number }): Move | null =>
  q && q.last > 0 ? { last: q.last, chg: q.chg, pct: (q.chg / (q.last - q.chg)) * 100 } : null;
const rsx = (x: number) => `${x < 0 ? "−" : "+"}₹${Math.abs(Math.round(x)).toLocaleString("en-IN")}`;

async function eodRow(store: SupabaseStore, date: string): Promise<Record<string, any> | null> {
  const { data } = await store.db.from("market_eod").select("*").eq("date", date).maybeSingle();
  return data;
}
async function saveEod(store: SupabaseStore, date: string, patch: Record<string, unknown>) {
  const { error } = await store.db.from("market_eod").upsert({ date, ...patch, updated_at: new Date().toISOString() });
  if (error) await store.log("market_eod", "warn", error.message);
}
async function tradingToday(store: SupabaseStore) {
  const today = todayIst();
  const holidays = await jobs.resolveHolidays(new UpstoxClient(null), store, today);
  return { today, holidays, trading: isTradingDay(today, holidays) };
}

/** 08:45: yesterday's close, VIX, sectors, GIFT Nifty → likely open → expected bias, ladder, FII, login status. */
async function premarketReportJob(store: SupabaseStore, test = false): Promise<Record<string, unknown>> {
  const { today, holidays, trading } = await tradingToday(store);
  if (!trading && !test) return { skipped: "not a trading day" };
  const lv = test ? await store.getLevelsFull({ onOrBefore: nextTradingDay(today, holidays) }) : await store.getLevelsFull({ date: today });
  const day = lv?.date ?? today, prev = lv?.based_on ?? prevTradingDay(today, holidays);
  const [pd, pd2, eod] = await Promise.all([store.getDaily(prev), store.getDaily(prevTradingDay(prev, holidays)), eodRow(store, prev)]);
  if (!lv || !pd) {
    if (!test) await telegram(`🌅 Pre-market: today's levels are missing (yesterday's 15:45 job didn't finish). The 09:20 plan will recompute them.`);
    return { levels: false };
  }
  let gift = null;
  try { gift = await fetchGift(); } catch (e) { await store.log("premarket_report", "warn", `GIFT Nifty not read: ${(e as Error).message}`); }
  const r = premarketReport({ today: day, prevDate: prev, lv, prev: pd, prevChg: pd2 ? pd.c - pd2.c : null, vix: eod?.vix ?? null,
    sectors: eod?.sectors ?? null, gift, fii: await fiiContext(store, prev, holidays), login: Boolean(await store.getValidToken()), cpr: await cprCfg(store) });
  await telegram((test ? "🧪 TEST (sample of the 08:45 message)\n\n" : "") + r.text);
  if (!test) await saveEod(store, day, { expected: { bias: r.expected, implied: r.implied, gift } });
  return { expected: r.expected, implied: r.implied, gift: Boolean(gift) };
}

/** 09:05: one more nudge if Upstox still isn't approved. */
async function tokenReminder(store: SupabaseStore): Promise<Record<string, unknown>> {
  const { trading } = await tradingToday(store);
  if (!trading) return { skipped: "not a trading day" };
  if (await store.getValidToken()) return { token: true };
  let resent = false;
  try { resent = (await requestToken(store, "reminder")).sent; } catch (e) { await store.log("token_request", "warn", (e as Error).message); }
  const app = await store.app();
  await telegram(`⏰ Upstox still not approved.${resent ? " I've sent the request to your phone again (Upstox app / WhatsApp)." : ""} Approve it before 09:20 for today's plan.\nOr log in on the dashboard: ${app.dashboard_url ?? ""}`);
  return { token: false, resent };
}

/** 09:09: Nifty's opening price from the pre-open session, the gap and where it opens. */
async function preopenJob(store: SupabaseStore, test = false): Promise<Record<string, unknown>> {
  const { today, holidays, trading } = await tradingToday(store);
  if (!trading && !test) return { skipped: "not a trading day" };
  const token = await store.getValidToken();
  if (!token) { await store.log("preopen", "info", "skipped: Upstox not approved"); return { token: false }; }
  const lv = test ? await store.getLevelsFull({ onOrBefore: nextTradingDay(today, holidays) }) : await store.getLevelsFull({ date: today });
  if (!lv) return { levels: false };
  const q = await new UpstoxClient(token).quotes([NIFTY, VIX_KEY]);
  const n = q[NIFTY];
  await store.log("preopen", "info", "quote at pre-open", { nifty: n ?? null, vix: q[VIX_KEY] ?? null });
  const price = !test && n && n.chg !== 0 ? n.last : test ? lv.PDC + 60 : null; // unchanged from the close = not opened yet
  const expected = ((await eodRow(store, lv.date))?.expected?.bias ?? null);
  const m = preopenMessage({ today: lv.date, lv, price, vix: test ? null : toMove(q[VIX_KEY]), expected });
  await telegram((test ? "🧪 TEST (sample of the 09:09 message — made-up opening price)\n\n" : "") + m.text);
  return { price, bias: m.bias };
}

/** "Your day" lines for 16:00 (details stay in the 15:50 report). */
async function yourDay(store: SupabaseStore, date: string): Promise<string[]> {
  const [{ data: rd }, { data: rt }, { data: pr }, { data: sa }, { data: rc }] = await Promise.all([
    store.db.from("real_days").select("pnl").eq("date", date).maybeSingle(),
    store.db.from("real_trades").select("id").eq("date", date),
    store.db.from("practice_trades").select("pnl_rs,status").eq("date", date),
    store.db.from("signal_alerts").select("status,pts,sent").eq("date", date).eq("sent", true),
    store.db.from("research_calls").select("status,sim,posted_at").gte("posted_at", `${date}T00:00:00+05:30`).lt("posted_at", `${addDays(date, 1)}T00:00:00+05:30`),
  ]);
  const out: string[] = [];
  const nt = (rt ?? []).length;
  out.push(rd && nt ? `Upstox ${rsx(Number(rd.pnl))} (${nt} trade${nt === 1 ? "" : "s"})` : "Upstox: no trades");
  const p = ((pr ?? []) as any[]).filter((x) => x.pnl_rs != null);
  if (p.length) out.push(`Practice ${rsx(p.reduce((a, x) => a + Number(x.pnl_rs), 0))} (${p.length} trade${p.length === 1 ? "" : "s"})`);
  const s = (sa ?? []) as any[];
  out.push(s.length ? `Signals: ${s.length} sent · ${s.filter((x) => x.status === "HIT").length} hit / ${s.filter((x) => x.status === "MISS").length} miss` +
    ` (${Math.round(s.reduce((a, x) => a + Number(x.pts ?? 0), 0))} pts)` : "Signals: none sent");
  const r = (rc ?? []) as any[];
  if (r.length) {
    const filled = r.filter((x) => x.sim?.entry === "FILLED");
    const c = filled.reduce((a, x) => a + Number(x.sim?.c?.pnl_lot ?? 0), 0);
    out.push(`Research: ${r.length} call${r.length === 1 ? "" : "s"} · ${filled.length} entered (paper)${filled.length ? ` · intraday ${rsx(c)}/lot` : ""}`);
  }
  out.push("Full details: the 15:50 day report.");
  return out;
}

/** 16:00: close, VIX, sectors, scorecard, your day, tomorrow's ladder + chart, data line. Saves VIX/sectors/OI for 08:45. */
async function postMarketJob(store: SupabaseStore, test = false): Promise<Record<string, unknown>> {
  const { today: t0, holidays, trading } = await tradingToday(store);
  if (!trading && !test) return { skipped: "not a trading day" };
  const token = await store.getValidToken();
  if (!token) { await store.log("post_market", "warn", "skipped: Upstox not logged in (15:45 already alerted)"); return { token: false }; }
  const today = test && !(await store.getDaily(t0)) ? prevTradingDay(t0, holidays) : t0;
  const client = new UpstoxClient(token);
  const daily = await store.getDaily(today);
  if (!daily) { await telegram(`🌇 Post-market report skipped: today's candles weren't saved (see the 15:45 alert).`); return { daily: false }; }
  const prevD = await store.getDaily(prevTradingDay(today, holidays));
  const chg = prevD ? daily.c - prevD.c : null;
  let vix: Move | null = null, sectors: Sector[] | null = null;
  try {
    const q = await client.quotes([VIX_KEY, ...Object.keys(SECTORS)]);
    vix = toMove(q[VIX_KEY]);
    sectors = Object.entries(SECTORS).map(([k, name]) => ({ name, m: toMove(q[k]) })).filter((x) => x.m).map((x) => ({ name: x.name, pct: Math.round(x.m!.pct * 100) / 100 }));
  } catch (e) { await store.log("post_market", "warn", `VIX/sectors not read: ${(e as Error).message}`); }
  const next = nextTradingDay(today, holidays);
  let nextLv = await store.getLevelsFull({ date: next });
  if (nextLv) {
    try { // tomorrow's biggest call/put OI from today's closing chain (09:20 refreshes it)
      const cache = selectExpiries(await client.optionContracts(NIFTY), next, holidays);
      const oi = maxOiStrikes(await client.optionChain(NIFTY, cache.current_expiry));
      await store.saveOi(next, { ...oi, oi_expiry: cache.current_expiry });
      nextLv = { ...nextLv, maxCallOI: oi.maxCallOI, maxPutOI: oi.maxPutOI };
    } catch (e) { await store.log("post_market", "warn", `closing OI not saved: ${(e as Error).message}`); }
  }
  const lv = await store.getLevelsFull({ date: today });
  const c1 = await store.getIntraday(today, "1m");
  const p920 = c1.find((k) => candleSlot(k.t) >= "09:20")?.o ?? null;
  const p1515 = c1.filter((k) => candleSlot(k.t) <= "15:14").at(-1)?.c ?? null;
  const expected = ((await eodRow(store, today))?.expected?.bias ?? null);
  const score = lv ? scoreDay(lv, p920, p1515, expected, chg) : null;
  const skipped: string[] = [];
  for (let d = addDays(today, 1); d < next; d = addDays(d, 1)) if (weekday(d) < 5) skipped.push(dayLabel(d));
  const check = await store.getCheck(today);
  const day: Ohlc = { o: daily.o, h: daily.h, l: daily.l, c: daily.c };
  const text = (test ? "🧪 TEST (sample of the 16:00 message)\n\n" : "") + postMarket({ today, day, chg, vix, sectors, score, yourDay: await yourDay(store, today),
    next, nextLv, skipped, data: (check?.status as "ok" | "warn" | "error" | undefined) ?? null, cpr: await cprCfg(store) });
  let png: Uint8Array | null = null;
  if (nextLv) {
    const { svg } = buildChartSvg({ title: `NIFTY · ${dayLabel(today)} close`, subtitle: `Candles: ${dayLabel(today)} (15-min)  ·  Levels for ${dayLabel(next)}`,
      badge: { text: `Plan for ${dayLabel(next)}`, tone: "info" }, candles: await store.getIntraday(today, "15m"), levels: nextLv, prevName: dayShort(today), now: null });
    png = await svgToPng(svg);
  }
  const app = await store.app();
  await sendTelegramPhoto(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), text, png, app.dashboard_url);
  await saveEod(store, today, { nifty: { ...day, chg }, vix, sectors, score }); // data, also saved by a test run
  return { vix: Boolean(vix), sectors: sectors?.length ?? 0, next, score: Boolean(score) };
}

/** Samples of the 16:00 / 08:45 / 09:09 messages, marked TEST. Saves only market data (VIX, sectors, closing OI), never messages state. */
async function testBriefs(store: SupabaseStore): Promise<Record<string, unknown>> {
  const post = await postMarketJob(store, true); // first: it saves today's VIX / sectors / closing OI that 08:45 reads
  return { post, premarket: await premarketReportJob(store, true), preopen: await preopenJob(store, true) };
}

async function runJob(store: SupabaseStore, name: string, fn: (s: SupabaseStore) => Promise<Record<string, unknown>>) {
  try {
    return await fn(store);
  } catch (e) {
    const err = e as Error;
    await store.log(name, "error", `${err.name}: ${err.message}`, { stack: (err.stack ?? "").slice(-1500) });
    if (e instanceof UpstoxAuthError) {
      await store.markTokenInvalid(err.message);
      const app = await store.app();
      await telegram(`❌ ${name}: Upstox token rejected. Please log in again:\n${app.dashboard_url ?? ""}`);
    } else {
      await telegram(`❌ ${name} failed: ${err.name}: ${err.message.slice(0, 300)}`);
    }
    throw new HttpError(500, `${name} failed: ${err.message}`);
  }
}

// --------------------------------------------------------------------------- owner actions
async function requireOwner(store: SupabaseStore, req: Request): Promise<string> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) throw new HttpError(401, "Not signed in.");
  const { data, error } = await store.db.auth.getUser(jwt);
  if (error || !data.user) throw new HttpError(401, "Not signed in.");
  if (!(await store.isOwner(data.user.id))) throw new HttpError(403, "Not allowed.");
  return data.user.id;
}

async function ownerClient(store: SupabaseStore): Promise<UpstoxClient> {
  const token = await store.getValidToken();
  if (!token) throw new HttpError(412, "Log in to Upstox first.");
  return new UpstoxClient(token);
}

async function upstoxCall<T>(store: SupabaseStore, job: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof UpstoxAuthError) {
      await store.markTokenInvalid(e.message);
      throw new HttpError(401, "Upstox token rejected; log in again.");
    }
    if (e instanceof UpstoxError || e instanceof RangeError || (e instanceof Error && /option chain|expiries/.test(e.message))) {
      await store.log(job, "error", (e as Error).message);
      throw new HttpError(502, (e as Error).message);
    }
    throw e;
  }
}

// --------------------------------------------------------------------------- router
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const store = new SupabaseStore();
  let body: Record<string, any> = {};
  try { body = await req.json(); } catch { /* empty body */ }
  const action = String(body.action ?? "");

  try {
    // Scheduler path
    const cronSecret = req.headers.get("x-cron-secret");
    if (cronSecret !== null) {
      if (!(await store.checkCronSecret(cronSecret))) throw new HttpError(401, "Bad scheduler secret.");
      if (action === "premarket_check") return json(await runJob(store, action, premarketCheck));
      if (action === "daily_levels") return json(await runJob(store, action, dailyLevels));
      if (action === "test_telegram") return json(await testTelegram(store));
      if (action === "request_token") return json(await scheduledTokenRequest(store));
      if (action === "premarket_report") return json(await runJob(store, action, (st) => premarketReportJob(st)));
      if (action === "token_reminder") return json(await runJob(store, action, tokenReminder));
      if (action === "preopen") return json(await runJob(store, action, (st) => preopenJob(st)));
      if (action === "post_market") return json(await runJob(store, action, (st) => postMarketJob(st)));
      if (action === "test_briefs") return json(await testBriefs(store));
      throw new HttpError(400, `Unknown scheduled action: ${action}`);
    }

    // Owner path
    const uid = await requireOwner(store, req);
    switch (action) {
      case "status":
        return json({ owner: true, today: todayIst(), now_ist: istParts(new Date()).hhmm, token: Boolean(await store.getValidToken()) });

      case "login_url": {
        const key = env("UPSTOX_API_KEY");
        if (!key) throw new HttpError(412, "UPSTOX_API_KEY secret is not set in Supabase.");
        const state = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
        await store.saveOauthState(state, uid);
        return json({ url: buildAuthorizeUrl(key, (await store.app()).upstox_redirect_uri, state) });
      }

      case "backfill": {
        let start: string, end: string;
        try { [start, end] = jobs.backfillWindow(String(body.from ?? ""), String(body.to ?? ""), new Date()); }
        catch (e) { throw new HttpError(400, (e as Error).message); }
        const client = await ownerClient(store);
        const band = await settingsBand(store);
        const reports = await upstoxCall(store, "backfill", async () => {
          const holidays = await jobs.resolveHolidays(client, store, todayIst());
          return await jobs.storeRange(client, store, start, end, todayIst(), holidays, band);
        });
        await store.log("backfill", "info", `Backfilled ${start}..${end}`,
          { days: reports.length, statuses: Object.fromEntries(reports.map((r) => [r.date, r.status])) });
        return json({ from: start, to: end, days: reports.map((r) => ({ date: r.date, status: r.status, counts: r.counts, levels_for: r.levels_for ?? null })) });
      }

      case "refresh_premarket": {
        const client = await ownerClient(store);
        const today = todayIst();
        const band = await settingsBand(store);
        const res = await upstoxCall(store, "refresh_premarket", async () => {
          const holidays = await jobs.resolveHolidays(client, store, today);
          if (!isTradingDay(today, holidays)) throw new RangeError(`${today} is not a trading day.`);
          return await jobs.runPremarket(client, store, today, holidays, band);
        });
        return json({ date: today, maxCallOI: res.maxCallOI, maxPutOI: res.maxPutOI, trade_expiry: res.instruments.trade_expiry, lot_size: res.instruments.lot_size });
      }

      case "today_candles": {
        const client = await ownerClient(store);
        const today = todayIst();
        const rows = await upstoxCall(store, "today_candles", () => client.intradayCandles(NIFTY_INDEX_KEY, "minutes", 15));
        return json({ date: today, candles: rows.filter((c) => c.t.startsWith(today)) });
      }

      case "test_telegram":
        return json(await testTelegram(store));

      case "request_token": {
        try { return json(await requestToken(store, "dashboard")); }
        catch (e) { throw new HttpError(502, (e as Error).message); }
      }

      // Manual "run now" of the scheduled jobs, for testing from the dashboard.
      case "premarket_check":
        return json(await runJob(store, action, premarketCheck));
      case "daily_levels":
        if (istParts(new Date()).minutes < 15 * 60 + 31) throw new HttpError(400, "daily_levels can only run after 15:31 IST (needs the full day).");
        return json(await runJob(store, action, dailyLevels));

      default:
        throw new HttpError(400, `Unknown action: ${action}`);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
