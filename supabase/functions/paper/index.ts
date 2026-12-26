// Edge Function `paper` — Phase 4 paper trading (main plan = variant B, "Trend Rider"). SIGNALS ONLY: no order code.
// Auth: scheduler secret (x-cron-secret) only — started by pg_cron.
// Actions: candle_scan (after each 15-min close) | track (every minute) | paper_eod {date?} (after 15:45 job)
//          breakout {date?, dry?} (15:36, again 15:44) and dd {date?, dry?} (15:37, again 15:45): range breakout and DD Nifty on paper
//          beside Trend Rider — silent, shown in the 16:00 summary
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { type BreakoutRow, brkResult, brkSignal } from "../_shared/brklive.ts";
import type { Candle } from "../_shared/candles.ts";
import { ddResult, ddSignal } from "../_shared/ddlive.ts";
import { computeLevels, type ExpiryCache } from "../_shared/levels.ts";
import { sendTelegram } from "../_shared/notify.ts";
import { pickExpiry } from "../_shared/optbt.ts";
import { researchToken } from "../_shared/research_token.ts";
import { runScan, type SignalRow } from "../_shared/scan.ts";
import { DEFAULT_SHADOW, paperSummary, shadowDay } from "../_shared/shadow.ts";
import { SupabaseStore } from "../_shared/store.ts";
import { settingsFrom } from "../_shared/strategy.ts";
import { addDays, istParts, isTradingDay, prevTradingDay, todayIst } from "../_shared/time.ts";
import { runTrack } from "../_shared/track.ts";
import { NIFTY_INDEX_KEY, UpstoxAuthError, UpstoxClient } from "../_shared/upstox.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const env = (k: string) => Deno.env.get(k) ?? undefined;

async function ctx(store: SupabaseStore) {
  const today = todayIst();
  const holidays = new Set<string>(((await store.getHolidays())?.dates ?? []) as string[]);
  const app = await store.app();
  const notify = async (t: string) => { await sendTelegram(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), t, app.dashboard_url); };
  return { today, trading: isTradingDay(today, holidays), notify };
}

/** After each 15-min candle close (09:31 … 15:16 IST): resolve pending, evaluate the new candle (variant B). */
async function candleScan(store: SupabaseStore) {
  const { today, trading, notify } = await ctx(store);
  if (!trading) return { skipped: "not a trading day" };
  const token = await store.getValidToken();
  if (!token) { await store.log("candle_scan", "warn", "No Upstox token — scan skipped"); return { skipped: "no token" }; }
  const lv = await store.getLevelsFull({ date: today });
  if (!lv) { await store.log("candle_scan", "warn", `No levels for ${today} — scan skipped`); return { skipped: "no levels" }; }
  const client = new UpstoxClient(token);
  const now = Date.now();
  const intraday = (await client.intradayCandles(NIFTY_INDEX_KEY, "minutes", 15))
    .filter((c) => c.t.startsWith(today) && new Date(c.t).getTime() + 15 * 60_000 <= now);
  return await runScan({
    today, candles: [...await store.recent15m(today, 12), ...intraday], levels: lv, settings: settingsFrom(await store.settings()),
    signalsToday: await store.signalsFor(today),
    chain: async () => {
      const inst = await store.getConfig<ExpiryCache>("instruments");
      if (!inst || inst.for_date !== today) return null;
      return { rows: await client.optionChain(NIFTY_INDEX_KEY, inst.trade_expiry), expiry: inst.trade_expiry, lotSize: inst.lot_size };
    },
    insert: (r) => store.insertSignal(r), update: (id, p) => store.updateSignal(id, p), notify,
    log: (level, m, data) => store.log("candle_scan", level, m, data),
  });
}

/** Every minute 09:31–15:20 IST while a signal is pending/open: 1-min trigger, SL, target, 15:15 exit. */
async function track(store: SupabaseStore) {
  const now = istParts(new Date()).hhmm;
  if (now < "09:31" || now > "15:20") return { skipped: "outside market hours" };
  const { today, notify } = await ctx(store);
  const signals = (await store.signalsFor(today)).filter((x) => x.status === "PENDING" || x.status === "TRIGGERED");
  if (!signals.length) return { skipped: "nothing open" };
  const token = await store.getValidToken();
  if (!token) return { skipped: "no token" };
  const client = new UpstoxClient(token);
  const nowMs = Date.now();
  const oneMin = (await client.intradayCandles(NIFTY_INDEX_KEY, "minutes", 1))
    .filter((c) => c.t.startsWith(today) && new Date(c.t).getTime() + 60_000 <= nowMs);
  const cache = new Map<string, Candle[]>();
  const res = await runTrack({
    today, now, signals, oneMin, settings: settingsFrom(await store.settings()), notify,
    optionCandles: async (key) => {
      if (!cache.has(key)) cache.set(key, key ? (await client.intradayCandles(key, "minutes", 1)).filter((c) => c.t.startsWith(today)) : []);
      return cache.get(key)!;
    },
    update: (id, p) => store.updateSignal(id, p),
  });
  if (Object.keys(res).length) await store.log("track", "info", `track ${now}`, res);
  return res;
}

/** After the 15:45 job stored today's candles: background variants + the evening paper summary. */
async function paperEod(store: SupabaseStore, date?: string) {
  const c = await ctx(store);
  const today = date ?? c.today;
  if (!date && !c.trading) return { skipped: "not a trading day" };
  const raw = await store.settings();
  const st = settingsFrom(raw);
  const lv = await store.getLevelsFull({ date: today });
  const prevDaily = lv ? await store.getDaily(lv.based_on) : null;
  const today1 = await store.getIntraday(today, "1m");
  let shadow: { variant: string; status: string; r_mult: number | null }[] = [];
  if (lv && prevDaily && today1.length) {
    const keep = Array.isArray(raw.shadow_variants) ? (raw.shadow_variants as string[]) : DEFAULT_SHADOW;
    const rows = shadowDay(await store.recent15m(today, 12), await store.getIntraday(today, "15m"), today1, lv.based_on, prevDaily, today, st, keep);
    const del = await store.db.from("shadow_trades").delete().eq("date", today);
    if (del.error) throw new Error(del.error.message);
    if (rows.length) { const ins = await store.db.from("shadow_trades").insert(rows); if (ins.error) throw new Error(ins.error.message); }
    shadow = rows;
  } else await store.log("paper_eod", "warn", `No stored candles/levels for ${today}; background variants skipped`);
  const start = (raw.paper_start as string | undefined) ?? null;
  let q = store.db.from("signals").select("*").in("status", ["TARGET", "SL", "TIME_EXIT"]);
  if (start) q = q.gte("date", start);
  const { data: closed, error } = await q;
  if (error) throw new Error(error.message);
  await c.notify(paperSummary(today, await store.signalsFor(today), (closed ?? []) as SignalRow[], shadow, start));
  await store.log("paper_eod", "info", `Paper EOD ${today}: ${shadow.length} background rows`);
  return { date: today, shadow_rows: shadow.length };
}

type Contract = { expiry?: string; strike_price?: number; instrument_type?: string; instrument_key?: string };
/** Shared by the after-close paper setups (range breakout, DD Nifty): skip checks, read-only market data, one saved row per day in `table`.
 *  `date` (a past day of the current weekly expiry) with `dry` only returns the result. */
async function afterClose(store: SupabaseStore, name: string, table: string, date: string | undefined, dry: boolean,
  work: (x: { day: string; client: UpstoxClient; oneMin: Candle[]; get: (key: string, n: number) => Promise<Candle[]>; contracts: () => Promise<{ exp: string; key: (strike: number, side: string) => string | null }> }) => Promise<BreakoutRow>): Promise<Record<string, unknown>> {
  const today = todayIst(), day = date ?? today;
  const holidays = new Set<string>(((await store.getHolidays())?.dates ?? []) as string[]);
  if (!isTradingDay(day, holidays)) return { skipped: "not a trading day" };
  if (day === today && istParts(new Date()).hhmm < "15:30") return { skipped: "market still open" };
  const done = await store.db.from(table).select("status").eq("date", day).maybeSingle();
  if (done.error) throw new Error(done.error.message);
  if (done.data && done.data.status !== "NO_PRICE" && !dry) return { skipped: "already done", status: done.data.status };
  const token = await researchToken(store.db);
  if (!token) throw new Error("no Upstox token");
  const client = new UpstoxClient(token);
  const get = async (key: string, n: number) => (day === today ? await client.intradayCandles(key, "minutes", n) : await client.historicalCandles(key, "minutes", n, day, day)).filter((c) => c.t.startsWith(day));
  const oneMin = await get(NIFTY_INDEX_KEY, 1);
  if (oneMin.length < 360) throw new Error(`incomplete Nifty candles: ${oneMin.length} one-minute`);
  const contracts = async () => {
    const list = (await client.optionContracts(NIFTY_INDEX_KEY)) as Contract[];
    const exp = pickExpiry(day, [...new Set(list.map((c) => String(c.expiry).slice(0, 10)))], (d) => prevTradingDay(d, holidays));
    if (!exp) throw new Error("no weekly expiry found");
    return { exp, key: (strike: number, side: string) => list.find((c) => String(c.expiry).startsWith(exp) && Number(c.strike_price) === strike && c.instrument_type === side)?.instrument_key ?? null };
  };
  const row = await work({ day, client, oneMin, get, contracts });
  if (!dry) {
    const up = await store.db.from(table).upsert({ ...row, computed_at: new Date().toISOString() });
    if (up.error) throw new Error(up.error.message);
    await store.log(name, "info", `${name} ${day}: ${row.status}`, { ...row });
  }
  return { ...row, dry };
}
/** The day's range breakout replayed minute by minute on Nifty and the option (rules: _shared/brklive.ts). */
const breakout = (store: SupabaseStore, date?: string, dry = false) => afterClose(store, "breakout", "paper_breakout", date, dry, async ({ day, oneMin, get, contracts }) => {
  const [d15, before] = await Promise.all([get(NIFTY_INDEX_KEY, 15), store.recent15m(day, 20)]);
  if (d15.length < 25) throw new Error(`incomplete Nifty candles: ${d15.length} fifteen-minute`);
  const g = brkSignal([...before, ...d15], oneMin, day);
  if (typeof g === "string") return { date: day, status: "NO_TRADE", reason: g };
  const c = await contracts(), key = c.key(g.strike, g.s.side);
  if (!key) throw new Error(`no option contract for ${g.strike} ${g.s.side}`);
  return brkResult(day, g, await get(key, 1), oneMin, c.exp, key);
});
/** The day's first DD Nifty trade (rules: _shared/ddlive.ts). */
const ddNifty = (store: SupabaseStore, date?: string, dry = false) => afterClose(store, "dd", "paper_dd", date, dry, async ({ day, client, oneMin, get, contracts }) => {
  const [warm, daily] = await Promise.all([client.historicalCandles(NIFTY_INDEX_KEY, "minutes", 1, addDays(day, -27), addDays(day, -1)), client.historicalCandles(NIFTY_INDEX_KEY, "days", 1, addDays(day, -15), addDays(day, -1))]);
  const prev = daily.filter((d) => d.t.slice(0, 10) < day).sort((a, b) => a.t.localeCompare(b.t)).pop();
  if (!prev || warm.length < 3000) throw new Error(`not enough past Nifty candles: ${warm.length} one-minute`);
  const t = ddSignal([...warm, ...oneMin].sort((a, b) => a.t.localeCompare(b.t)), day, computeLevels(prev, 20));
  if (!t) return { date: day, status: "NO_TRADE", reason: "the four conditions never met together" };
  const c = await contracts(), seen = new Map<string, { key: string; candles: Candle[] }>();
  return await ddResult(day, t, c.exp, async (strike, side) => {
    const id = `${strike}${side}`, key = c.key(strike, side);
    if (!seen.has(id)) seen.set(id, { key: key ?? "", candles: key ? await get(key, 1) : [] });
    return seen.get(id)!;
  });
});

Deno.serve(async (req) => {
  const store = new SupabaseStore();
  if (!(await store.checkCronSecret(req.headers.get("x-cron-secret")))) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action ?? "");
  const jobs: Record<string, () => Promise<Record<string, unknown>>> = {
    candle_scan: () => candleScan(store), track: () => track(store),
    paper_eod: () => paperEod(store, body.date ? String(body.date) : undefined),
    breakout: () => breakout(store, body.date ? String(body.date) : undefined, body.dry === true),
    dd: () => ddNifty(store, body.date ? String(body.date) : undefined, body.dry === true),
  };
  if (!jobs[action]) return json({ error: `unknown action ${action}` }, 400);
  try {
    return json(await jobs[action]());
  } catch (e) {
    const err = e as Error;
    await store.log(action, "error", `${err.name}: ${err.message}`, { stack: (err.stack ?? "").slice(-1500) });
    if (action === "breakout" || action === "dd") return json({ error: err.message }, 500); // silent; it may use the Analytics token, so the login state is not touched
    if (e instanceof UpstoxAuthError) await store.markTokenInvalid(err.message);
    if (action !== "track" || e instanceof UpstoxAuthError) {
      await sendTelegram(env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID"), `❌ ${action} failed: ${err.message.slice(0, 300)}`);
    }
    return json({ error: err.message }, 500);
  }
});
