// Research (owner, 2 Dec 2026): Trend Rider current rules vs v2 (level-based stop/target, 09:20 bias, breakeven, 15/30/45-min exit),
// priced with REAL 1-min option candles (expired-instruments API for past expiries) and real Upstox charges. No orders, no alerts.
// POST {from, to} (≤ ~1 month per call) with the scheduler secret → rows in option_bt (test = "tr_<variant>").
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import type { Candle } from "../_shared/candles.ts";
import { planFor, simulateExit } from "../_shared/backtest.ts";
import { computeLevels } from "../_shared/levels.ts";
import { atmStrike, closeAt, LOT, pickExpiry } from "../_shared/optbt.ts";
import { legCharges } from "../_shared/practice.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { atrSeries, ema, evaluateSetup, settingsFrom, type Side } from "../_shared/strategy.ts";
import { candleDate, candleSlot } from "../_shared/time.ts";
import { dayLevels, openingRange, planV2, simulateHold, simulateV2, V2_DEFAULTS, type V2Opts } from "../_shared/trv2.ts";
import { simulateSplit } from "../_shared/ideas.ts";
import { brkDay } from "../_shared/brk.ts";
import { brkInd } from "../_shared/brklive.ts";
import { bars5m, ddDay, ddInd, type Step, strikeNear } from "../_shared/dd.ts";
import { net, TWO, TWO_VARIANTS, twoSl } from "../_shared/twosl.ts";
import { fboDay } from "../_shared/fbo.ts";
import { TRN, trnDay } from "../_shared/trn.ts";
import { type Day, drawMinutes, rng, type Setup, trade } from "../_shared/rnd.ts";
import { researchToken } from "../_shared/research_token.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const r2 = (x: number) => Math.round(x * 100) / 100;
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const wd = (d: string) => (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7;
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** 09:20 morning bias (same rule as signals.ts morningBias): 1-min open at 09:20 vs CPR; inside CPR or within 20 of PDC → none. */
function morningBias(c1Day: Candle[], lv: { BC: number; TC: number; PDC: number }, band = 20): { bias: "UP" | "DOWN" | null } {
  const k = c1Day.find((x) => candleSlot(x.t) >= "09:20");
  if (!k) return { bias: null };
  const p = k.o;
  if ((p >= lv.BC && p <= lv.TC) || Math.abs(p - lv.PDC) <= band) return { bias: null };
  return { bias: p > lv.TC ? "UP" : "DOWN" };
}
function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}
const cfg = async (db: any, key: string) => (await db.from("app_config").select("value").eq("key", key).maybeSingle()).data?.value ?? null;

class Up {
  constructor(private token: string) {}
  async get(path: string): Promise<any> {
    for (let a = 0; a < 4; a++) {
      if (a) await new Promise((r) => setTimeout(r, 1200 * a));
      const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${this.token}` } });
      const t = await r.text();
      if (r.status === 429 || r.status >= 500) continue;
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${path.slice(0, 100)}: ${t.slice(0, 160)}`);
      return JSON.parse(t);
    }
    throw new Error(`Upstox retry limit ${path.slice(0, 100)}`);
  }
  candles(raw: any[][] | undefined): Candle[] { return (raw ?? []).map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4] })).sort((a, b) => a.t.localeCompare(b.t)); }
  async index(unit: string, n: number, from: string, to: string): Promise<Candle[]> {
    const out: Candle[] = [];
    for (let s = from; s <= to; s = addDays(s, 28)) { const e = addDays(s, 27) < to ? addDays(s, 27) : to; out.push(...this.candles((await this.get(`/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/${unit}/${n}/${e}/${s}`)).data?.candles)); }
    return out.sort((a, b) => a.t.localeCompare(b.t)).filter((c, i, a) => i === 0 || c.t !== a[i - 1].t);
  }
  expired: string[] = []; active: any[] = []; private cc = new Map<string, any[]>(); private oc = new Map<string, Candle[]>();
  async init() {
    this.expired = ((await this.get(`/v2/expired-instruments/expiries?instrument_key=${enc("NSE_INDEX|Nifty 50")}`)).data ?? []).map((e: string) => e.slice(0, 10));
    this.active = (await this.get(`/v2/option/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}`)).data ?? [];
  }
  get expiries() { return [...new Set([...this.expired, ...this.active.map((c) => String(c.expiry).slice(0, 10))])].sort(); }
  async key(expiry: string, strike: number, type: Side): Promise<string | null> {
    let list: any[];
    if (this.expired.includes(expiry)) {
      if (!this.cc.has(expiry)) this.cc.set(expiry, (await this.get(`/v2/expired-instruments/option/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=${expiry}`)).data ?? []);
      list = this.cc.get(expiry)!;
    } else list = this.active.filter((c) => String(c.expiry).startsWith(expiry));
    return list.find((x) => Number(x.strike_price) === strike && x.instrument_type === type)?.instrument_key ?? null;
  }
  async opt(key: string, day: string, expiry: string): Promise<Candle[]> {
    const k = `${key}@${day}`;
    if (!this.oc.has(k)) {
      const path = this.expired.includes(expiry) ? `/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${day}/${day}` : `/v3/historical-candle/${enc(key)}/minutes/1/${day}/${day}`;
      this.oc.set(k, this.candles((await this.get(path)).data?.candles));
    }
    return this.oc.get(k)!;
  }
}

// Round 1 (2 Dec, test prefix "tr_"): CUR vs v2 level-based V15/V30/V45/V30NB/V30W — v2 lost in every form (results kept in option_bt).
// Round 2 (3 Dec, prefix "tra_", owner chose option A): current entry/stop/2R target, different exits.
type V = { name: string; kind: "CUR" | "V2" | "A"; o?: V2Opts; a?: { hold: number | null; trail: boolean }; win: [string, string]; max: number; bias: boolean; itm?: number; split?: boolean };
const W: [string, string] = ["09:30", "14:30"];
// Round 3 (26 Dec 2026, prefix "trc_", body.set = "c60"): Trend Rider 60 as it is, 1 ITM, with the 09:20 trend only, and 2 lots (1R / cost).
const ROUND3: V[] = [
  { name: "C60", kind: "A", a: { hold: 60, trail: false }, win: W0(), max: 2, bias: false },
  { name: "C60I", kind: "A", a: { hold: 60, trail: false }, win: W0(), max: 2, bias: false, itm: 1 },
  { name: "C60T", kind: "A", a: { hold: 60, trail: false }, win: W0(), max: 2, bias: true },
  { name: "C60S", kind: "A", a: { hold: 60, trail: false }, win: W0(), max: 2, bias: false, split: true },
];
function W0(): [string, string] { return ["09:30", "14:30"]; }
const ROUND2: V[] = [
  { name: "CUR", kind: "CUR", win: W, max: 2, bias: false },
  { name: "C60", kind: "A", a: { hold: 60, trail: false }, win: W, max: 2, bias: false },
  { name: "C90", kind: "A", a: { hold: 90, trail: false }, win: W, max: 2, bias: false },
  { name: "C120", kind: "A", a: { hold: 120, trail: false }, win: W, max: 2, bias: false },
  { name: "CTR", kind: "A", a: { hold: null, trail: true }, win: W, max: 2, bias: false },
  { name: "C90TR", kind: "A", a: { hold: 90, trail: true }, win: W, max: 2, bias: false },
];

Deno.serve(async (req) => {
  const db = admin();
  const { data: okSecret } = await db.rpc("srv_check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!okSecret) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  const from = String(body.from), to = String(body.to);
  // an unknown set must never fall through to the Round 2 run, which rewrites tra_ rows (happened 30 Dec 2026 on a failed deploy)
  if (!["a", "c60", "brk", "two", "obs", "dd", "rnd", "fbo", "trn"].includes(body.set)) return json({ error: `unknown set: ${body.set ?? "none"} (Round 2 is "a")` }, 400);
  const VARIANTS = body.set === "c60" ? ROUND3 : ROUND2, PREFIX = body.set === "brk" ? "brk_" : body.set === "c60" ? "trc_" : "tra_";
  // Two-chart stop (26 Dec 2026): replays the stored obs_ paths, no Upstox calls. Rows two_BF_* / two_AF_*.
  if (body.set === "two") {
    const out: Record<string, unknown>[] = [];
    for (let a = 0; ; a += 100) {
      const { data, error } = await db.from("option_bt").select("test,date,expiry,side,entry_time,entry_value,pnl_rs,legs,extra").like("test", "obs\\_%").order("id").range(a, a + 99);
      if (error) return json({ error: error.message }, 500);
      for (const t of data ?? []) for (const v of TWO_VARIANTS) {
        const x = t.extra, r = twoSl(t.side, { entry: x.entry, sl: x.sl, target: x.target, R: x.R, opt: t.entry_value - 1 }, x.path, v.o);
        out.push({ test: `${t.test.replace("obs_", "two_")}_${v.name}`, date: t.date, expiry: t.expiry, side: t.side, status: r?.status ?? "SKIPPED", entry_time: t.entry_time, exit_day: t.date, exit_time: r?.exit ?? null,
          legs: t.legs, entry_value: t.entry_value, pnl_rs: r?.pnl ?? null, extra: { R: x.R, base: t.pnl_rs, stress: r?.stress ?? null } });
      }
      if ((data ?? []).length < 100) break;
    }
    const del = await db.from("option_bt").delete().like("test", "two\\_%"); if (del.error) return json({ error: del.error.message }, 500);
    for (let k = 0; k < out.length; k += 500) { const ins = await db.from("option_bt").insert(out.slice(k, k + 500)); if (ins.error) return json({ error: ins.error.message }, 500); }
    return json({ rows: out.length });
  }
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  const up = new Up(token as string), rows: Record<string, unknown>[] = [];
  try {
    await up.init();
    const s = { ...settingsFrom((await cfg(db, "settings")) ?? {}), sl_mode: "atr", paper_mode: true };
    const holidays = new Set<string>(((await cfg(db, "holidays"))?.dates ?? []) as string[]);
    const isTrading = (d: string) => wd(d) < 5 && !holidays.has(d);
    const prevTrading = (d: string) => { let p = addDays(d, -1); while (!isTrading(p)) p = addDays(p, -1); return p; };
    // Observation (26 Dec 2026): Nifty and option 1-min paths side by side for the filtered brk_ trades, entry → 15:14. Rows obs_AF / obs_BF.
    if (body.set === "obs") {
      const { data: tr, error } = await db.from("option_bt").select("test,date,expiry,side,status,entry_time,exit_time,entry_value,exit_value,pnl_rs,legs,extra")
        .in("test", ["brk_AF_TR", "brk_BF_TR"]).gte("date", from).lte("date", to).not("pnl_rs", "is", null);
      if (error) throw new Error(error.message);
      const nif = new Map((await up.index("minutes", 1, from, to)).map((c) => [c.t.slice(0, 16), c]));
      for (const t of tr ?? []) {
        const path = (await up.opt(t.legs.key, t.date, t.expiry)).filter((c) => { const m = candleSlot(c.t); return m >= t.entry_time.slice(0, 5) && m < "15:15"; })
          .flatMap((c) => { const n = nif.get(c.t.slice(0, 16)); return n ? [[candleSlot(c.t), n.h, n.l, n.c, c.h, c.l, c.c]] : []; });
        rows.push({ ...t, test: t.test.replace("brk_", "obs_").replace("_TR", ""), extra: { ...t.extra, path } });
      }
      const del = await db.from("option_bt").delete().like("test", "obs\\_%").gte("date", from).lte("date", to); if (del.error) throw new Error(del.error.message);
      for (let k = 0; k < rows.length; k += 100) { const ins = await db.from("option_bt").insert(rows.slice(k, k + 100)); if (ins.error) throw new Error(ins.error.message); }
      return json({ from, to, rows: rows.length });
    }
    // Trend Rider with / without the room rule (30 Dec 2026, rules in _shared/trn.ts and RESEARCH_QUEUE.md). Rows trn_<C60|NR60|CH|NRH>_<N|S1|S2>.
    if (body.set === "trn") {
      const [c15, c1, daily] = [await up.index("minutes", 15, addDays(from, -40), to), await up.index("minutes", 1, addDays(from, -21), to), await up.index("days", 1, addDays(from, -15), to)];
      const cl = c15.map((c) => c.c), e20 = ema(cl, s.ema_fast), e50 = ema(cl, s.ema_slow), atr = atrSeries(c15), b = bars5m(c1), x = ddInd(b);
      const byDay = new Map<string, Candle[]>(), b5 = new Map<string, Day["b5"]>(), idx = new Map<string, number[]>();
      for (const c of c1) { const d = candleDate(c.t); if (d >= from) (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(c); }
      b.forEach((c, i) => { const d = candleDate(c.t); if (d >= from) (b5.get(d) ?? b5.set(d, []).get(d)!).push({ end: toMin(candleSlot(c.t)) + 5, dir: x.dir[i] }); });
      c15.forEach((c, i) => { const d = candleDate(c.t); if (d >= from) (idx.get(d) ?? idx.set(d, []).get(d)!).push(i); });
      for (const [day, oneMin] of byDay) {
        const prev = daily.filter((d) => candleDate(d.t) < day).pop(), exp0 = pickExpiry(day, up.expiries, prevTrading), exp = exp0 && exp0 <= addDays(day, 16) ? exp0 : null; if (!prev) continue;
        const lv = { ...computeLevels(prev, s.no_trade_band), based_on: candleDate(prev.t) };
        for (const v of TRN) for (const t of trnDay({ c15, idxs: idx.get(day) ?? [], e20, e50, atr, lv, s, oneMin, b5: b5.get(day) ?? [] }, v)) {
          const strike = atmStrike(t.trigger), key = exp ? await up.key(exp, strike, t.side) : null, oc = key ? await up.opt(key, day, exp!) : [], end = t.exit >= "15:15" ? "15:14" : t.exit, oIn = closeAt(oc, day, t.entry), oOut = closeAt(oc, day, end);
          for (const cap of v.room ? [0] : [0, 1000, 2000]) {
            const row = { test: `trn_${v.name}_${cap ? `S${cap / 1000}` : "N"}`, date: day, expiry: exp, side: t.side, status: t.status, entry_time: t.entry, exit_day: day, exit_time: t.exit, legs: { strike, key },
              extra: { b_time: t.b_time, trigger: t.trigger, sl: t.sl, target: t.target, R: t.R, pts: r2(t.pts) } };
            if (oIn == null || oOut == null) { rows.push({ ...row, reason: "no option prices" }); continue; }
            const inP = oIn + 0.5, sell = (q: number) => Math.max(0.05, q - 0.5); let out = oOut;
            if (cap) for (const c of oc) { const m = candleSlot(c.t); if (m > t.entry && m < end && net(inP, sell(c.c)) <= -cap) { out = c.c; row.status = "CAP"; row.exit_time = m; break; } }
            rows.push({ ...row, entry_value: r2(inP), exit_value: r2(sell(out)), pnl_rs: Math.round(net(inP, sell(out))) });
          }
        }
      }
      const del = await db.from("option_bt").delete().like("test", "trn\\_%").gte("date", from).lte("date", to); if (del.error) throw new Error(del.error.message);
      for (let k = 0; k < rows.length; k += 200) { const ins = await db.from("option_bt").insert(rows.slice(k, k + 200)); if (ins.error) throw new Error(ins.error.message); }
      return json({ from, to, rows: rows.length, unpriced: rows.filter((r) => r.pnl_rs == null).length });
    }
    // Failed breakout (30 Dec 2026, rules in _shared/fbo.ts and RESEARCH_QUEUE.md). Rows fbo_<CL|T>_<ATM|P1>_<N|S1|S2>; fbo_CL_ATM_N also carries the random draws.
    if (body.set === "fbo") {
      const c1 = await up.index("minutes", 1, addDays(from, -21), to), daily = await up.index("days", 1, addDays(from, -15), to), b = bars5m(c1), x = ddInd(b);
      const byDay = new Map<string, Candle[]>(), idx = new Map<string, number[]>();
      for (const c of c1) { const d = candleDate(c.t); if (d >= from) (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(c); }
      b.forEach((c, i) => { const d = candleDate(c.t); if (d >= from) (idx.get(d) ?? idx.set(d, []).get(d)!).push(i); });
      for (const [day, ix] of idx) {
        const prev = daily.filter((d) => candleDate(d.t) < day).pop(), exp0 = pickExpiry(day, up.expiries, prevTrading), exp = exp0 && exp0 <= addDays(day, 16) ? exp0 : null; if (!prev) continue;
        const lv = computeLevels(prev, s.no_trade_band), oneMin = byDay.get(day)!;
        const load = async (strike: number, side: Side) => { const key = exp ? await up.key(exp, strike, side) : null; return key ? (await up.opt(key, day, exp!)).filter((c) => candleSlot(c.t) >= "09:15") : []; };
        for (const touch of [false, true]) {
          const t = fboDay(b, ix, x, lv, oneMin, touch); if (!t) continue;
          const atm = atmStrike(t.entry), before = `${pad(Math.floor((toMin(t.entry_time) - 1) / 60))}:${pad((toMin(t.entry_time) - 1) % 60)}`, end = t.exit_time >= "15:15" ? "15:14" : t.exit_time;
          for (const [tag, strike] of [["ATM", atm], ["P1", await strikeNear(atm, t.side, t.entry / 100, async (k) => closeAt(await load(k, t.side), day, before))]] as [string, number | null][]) {
            const oc = strike == null ? [] : await load(strike, t.side), oIn = closeAt(oc, day, t.entry_time), oOut = closeAt(oc, day, end);
            for (const cap of [0, 1000, 2000]) {
              const row = { test: `fbo_${touch ? "T" : "CL"}_${tag}_${cap ? `S${cap / 1000}` : "N"}`, date: day, expiry: exp, side: t.side, status: t.status as string, entry_time: t.entry_time, exit_day: day, exit_time: t.exit_time, legs: { strike },
                extra: { break: t.break_time, fail: t.fail_time, entry: t.entry, exit: t.exit, pts: r2(t.pts), dist: r2(t.dist) } as Record<string, unknown> };
              if (oIn == null || oOut == null) { rows.push({ ...row, reason: "no option prices" }); continue; }
              const inP = oIn + 1, sell = (v: number) => Math.max(0.05, v - 1); let out = oOut;
              if (cap) for (const c of oc) { const m = candleSlot(c.t); if (m > t.entry_time && m < end && net(inP, sell(c.c)) <= -cap) { out = c.c; row.status = "CAP"; row.exit_time = m; break; } }
              if (!touch && tag === "ATM" && !cap && body.random !== false) {
                const d: Day = { day, oneMin, b5: ix.map((i) => ({ end: toMin(candleSlot(b[i].t)) + 5, dir: x.dir[i] })), load }, draws: unknown[] = [];
                for (const m of drawMinutes("FB", rng(`fbo${day}`))) draws.push([m, await trade("FB", d, m, "CE", 0), await trade("FB", d, m, "PE", 0), d.b5.find((q) => q.end === toMin(m))?.dir ?? 0]);
                row.extra = { ...row.extra, again: await trade("FB", d, t.entry_time, t.side, 0), opp: await trade("FB", d, t.entry_time, t.side === "CE" ? "PE" : "CE", 0), draws };
              }
              rows.push({ ...row, entry_value: r2(inP), exit_value: r2(sell(out)), pnl_rs: Math.round(net(inP, sell(out))) });
            }
          }
        }
      }
      if (!body.dry) {
        const del = await db.from("option_bt").delete().like("test", "fbo\\_%").gte("date", from).lte("date", to); if (del.error) throw new Error(del.error.message);
        for (let k = 0; k < rows.length; k += 200) { const ins = await db.from("option_bt").insert(rows.slice(k, k + 200)); if (ins.error) throw new Error(ins.error.message); }
      }
      const main = rows.filter((r) => r.test === "fbo_CL_ATM_N");
      return json({ from, to, rows: rows.length, main: main.length, unpriced: rows.filter((r) => r.pnl_rs == null).length, different: main.filter((r) => r.pnl_rs != null && (r.extra as { again?: number }).again !== r.pnl_rs).length, ...(body.dry ? { sample: main.map((r) => [r.date, r.side, r.entry_time, r.pnl_rs]) } : {}) });
    }
    // Random-entry comparison (27 Dec 2026, rules in _shared/rnd.ts and RESEARCH_QUEUE.md). One row per real trade: pnl_rs = the real trade replayed, extra = stored P&L, other side, random draws.
    if (body.set === "rnd") {
      const TRN_SET = body.of === "trn"; // {"of":"trn"} = the two Trend Rider versions without the room rule → rnd_NR60 / rnd_NRH
      const SET: Record<string, Setup> = TRN_SET ? { trn_NR60_N: "TR", trn_NRH_N: "TH" } : { trc_C60: "TR", two_BF_CAPE: "BF", dd_S4_P1_N: "DD" };
      const label = (test: string) => TRN_SET ? test.split("_")[1] : SET[test];
      const { data: tr, error } = await db.from("option_bt").select("test,date,expiry,side,entry_time,pnl_rs,extra").in("test", Object.keys(SET)).gte("date", from).lte("date", to).not("pnl_rs", "is", null).order("date").order("entry_time");
      if (error) throw new Error(error.message);
      const real = (tr ?? []).filter((t) => SET[t.test] !== "DD" || t.extra.n === 0), c1 = await up.index("minutes", 1, addDays(from, -21), to), b = bars5m(c1), x = ddInd(b);
      const byDay = new Map<string, Candle[]>(), b5 = new Map<string, Day["b5"]>(), span = new Map<string, [string, string]>(), opt = new Map<string, Promise<Map<string, Candle[]>>>();
      for (const c of c1) { const d = candleDate(c.t); if (d >= from) (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(c); }
      b.forEach((c, i) => { const d = candleDate(c.t); if (d >= from) (b5.get(d) ?? b5.set(d, []).get(d)!).push({ end: toMin(candleSlot(c.t)) + 5, dir: x.dir[i] }); });
      for (const t of real) { const p = span.get(t.expiry); span.set(t.expiry, [p ? p[0] : t.date, t.date]); }
      let calls = 0;
      // one request per contract for all its days
      const contract = (exp: string, strike: number, side: Side) => {
        const id = `${exp}${strike}${side}`;
        if (!opt.has(id)) opt.set(id, (async () => {
          const out = new Map<string, Candle[]>(), key = await up.key(exp, strike, side); if (!key) return out;
          const [a, z] = span.get(exp)!; calls++;
          const raw = await up.get(up.expired.includes(exp) ? `/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${z}/${a}` : `/v3/historical-candle/${enc(key)}/minutes/1/${z}/${a}`);
          for (const c of up.candles(raw.data?.candles)) if (candleSlot(c.t) >= "09:15") { const d = candleDate(c.t); (out.get(d) ?? out.set(d, []).get(d)!).push(c); }
          return out;
        })());
        return opt.get(id)!;
      };
      for (const t of real) {
        const setup = SET[t.test], oneMin = byDay.get(t.date)!, R = Number(t.extra.R ?? 0), other: Side = t.side === "CE" ? "PE" : "CE", slot = String(t.entry_time).slice(0, 5);
        const day: Day = { day: t.date, oneMin, b5: b5.get(t.date)!, load: async (k, s2) => (await contract(t.expiry, k, s2)).get(t.date) ?? [] };
        const e = setup === "TR" || setup === "TH" ? Number(t.extra.trigger) : undefined, again = await trade(setup, day, slot, t.side, R, e), opp = await trade(setup, day, slot, other, R);
        const draws: [string, number | null, number | null, number][] = []; // minute, CE, PE, Supertrend side
        for (const m of drawMinutes(setup, rng(`${t.test}${t.date}${slot}`))) draws.push([m, await trade(setup, day, m, "CE", R), await trade(setup, day, m, "PE", R), day.b5.filter((q) => q.end <= toMin(m)).pop()?.dir ?? 0]);
        rows.push({ test: `rnd_${label(t.test)}`, date: t.date, expiry: t.expiry, side: t.side, status: "RND", entry_time: slot, pnl_rs: again, extra: { stored: t.pnl_rs, opp, draws } });
      }
      const bad = rows.filter((r) => r.pnl_rs !== (r.extra as { stored: number }).stored).map((r) => [r.test, r.date, r.pnl_rs, (r.extra as { stored: number }).stored]);
      if (!body.dry) {
        const del = await db.from("option_bt").delete().in("test", Object.keys(SET).map((k) => `rnd_${label(k)}`)).gte("date", from).lte("date", to); if (del.error) throw new Error(del.error.message);
        for (let k = 0; k < rows.length; k += 200) { const ins = await db.from("option_bt").insert(rows.slice(k, k + 200)); if (ins.error) throw new Error(ins.error.message); }
      }
      return json({ from, to, rows: rows.length, calls, different: bad.length, bad: bad.slice(0, 6), missing: rows.reduce((a, r) => a + (r.extra as { draws: unknown[][] }).draws.filter((q) => q[1] == null || q[2] == null).length, 0) });
    }
    // DD Nifty 4-indicator setup (26 Dec 2026, rules in _shared/dd.ts and RESEARCH_QUEUE.md). "steps" picks which steps to price. Rows dd_S<step>_<strike>_<N|C>.
    if (body.set === "dd") {
      const steps = (Array.isArray(body.steps) ? body.steps : [2, 3, 4]) as Step[];
      const c1 = await up.index("minutes", 1, addDays(from, -21), to), daily = await up.index("days", 1, addDays(from, -15), to), b = bars5m(c1), x = ddInd(b);
      const byDay = new Map<string, Candle[]>(), idx = new Map<string, number[]>();
      for (const c of c1) { const d = candleDate(c.t); if (d >= from) byDay.set(d, [...(byDay.get(d) ?? []), c]); }
      b.forEach((c, i) => { const d = candleDate(c.t); if (d >= from) idx.set(d, [...(idx.get(d) ?? []), i]); });
      for (const [day, ix] of idx) {
        const prev = daily.filter((d) => candleDate(d.t) < day).pop(), exp0 = pickExpiry(day, up.expiries, prevTrading), exp = exp0 && exp0 <= addDays(day, 16) ? exp0 : null;
        if (!prev) continue;
        const lv = computeLevels(prev, s.no_trade_band), oneMin = byDay.get(day)!;
        const load = async (strike: number, side: Side) => { const key = exp ? await up.key(exp, strike, side) : null; return key ? await up.opt(key, day, exp!) : []; };
        for (const step of steps) for (const [n, t] of ddDay(b, ix, x, lv, oneMin, step).entries()) {
          const atm = atmStrike(t.entry), before = `${pad(Math.floor((toMin(t.entry_time) - 1) / 60))}:${pad((toMin(t.entry_time) - 1) % 60)}`;
          const strikes: [string, number | null][] = [["ATM", atm]];
          if (step === 4) strikes.push(["P1", await strikeNear(atm, t.side, t.entry / 100, async (k) => closeAt(await load(k, t.side), day, before))]);
          for (const [tag, strike] of strikes) for (const cap of step === 4 ? [false, true] : [false]) {
            const row = { test: `dd_S${step}_${tag}_${cap ? "C" : "N"}`, date: day, expiry: exp, side: t.side, status: t.status, entry_time: t.entry_time, exit_day: day, exit_time: t.exit_time, legs: { strike },
              extra: { n, b_time: t.b_time, entry: t.entry, exit: t.exit, pts: r2(t.pts), dist: r2(t.dist) } as Record<string, unknown> };
            const oc = strike == null ? [] : (await load(strike, t.side)).filter((c) => candleSlot(c.t) >= "09:15"), oIn = closeAt(oc, day, t.entry_time);
            let out = closeAt(oc, day, t.exit_time >= "15:15" ? "15:14" : t.exit_time);
            if (oIn == null || out == null) { rows.push({ ...row, reason: "no option prices" }); continue; }
            const inP = oIn + 1, sell = (v: number) => Math.max(0.05, v - 1);
            if (cap) for (const c of oc) {
              const m = candleSlot(c.t);
              if (m <= t.entry_time || m >= (t.exit_time >= "15:15" ? "15:14" : t.exit_time)) continue;
              if (net(inP, sell(c.c)) <= -TWO.cap) { out = c.c; row.status = "CAP" as typeof row.status; row.exit_time = m; break; }
            }
            rows.push({ ...row, entry_value: r2(inP), exit_value: r2(sell(out)), pnl_rs: Math.round(net(inP, sell(out))) });
          }
        }
      }
      for (const step of steps) { const del = await db.from("option_bt").delete().like("test", `dd\\_S${step}\\_%`).gte("date", from).lte("date", to); if (del.error) throw new Error(del.error.message); }
      for (let k = 0; k < rows.length; k += 200) { const ins = await db.from("option_bt").insert(rows.slice(k, k + 200)); if (ins.error) throw new Error(ins.error.message); }
      return json({ from, to, rows: rows.length, unpriced: rows.filter((r) => r.pnl_rs == null).length });
    }
    const c15 = await up.index("minutes", 15, addDays(from, -40), to), c1 = await up.index("minutes", 1, from, to), daily = await up.index("days", 1, addDays(from, -15), to);
    const dailies = Object.fromEntries(daily.map((d) => [candleDate(d.t), d])), dd = Object.keys(dailies).sort();
    const byDay = new Map<string, Candle[]>(); for (const c of c1) { const d = candleDate(c.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(c); }
    const closes = c15.map((c) => c.c), e20 = ema(closes, s.ema_fast), e50 = ema(closes, s.ema_slow), at = atrSeries(c15);
    const days = [...byDay.keys()].filter((d) => d >= from && d <= to).sort();
    // Owner's red-green break / range breakout (26 Dec 2026, rules in _shared/brk.ts and RESEARCH_QUEUE.md)
    if (body.set === "brk") {
      const { b15, ind } = brkInd(c15);
      for (const day of days) {
        const prev = dd.filter((d) => d < day).pop(); if (!prev) continue;
        const lv = computeLevels(dailies[prev], s.no_trade_band) as any, oneMin = byDay.get(day)!;
        const levels = ["R2", "R1", "PDH", "TC", "BC", "PDC", "PDL", "S1", "S2"].map((n) => ({ name: n, v: lv[n] as number }));
        const exp0 = pickExpiry(day, up.expiries, prevTrading), exp = exp0 && exp0 <= addDays(day, 16) ? exp0 : null;
        for (const t of brkDay(b15, b15.map((c, i) => (candleDate(c.t) === day ? i : -1)).filter((i) => i >= 0), ind, levels, oneMin)) {
          const strike = atmStrike(t.entry), key = exp ? await up.key(exp, strike, t.s.side) : null, oc = key ? await up.opt(key, day, exp!) : [];
          const row = { test: `brk_${t.variant}`, date: day, expiry: exp, side: t.s.side, status: t.status, entry_time: t.s.entrySlot, exit_day: day, exit_time: t.exit, legs: { strike, key },
            extra: { b_time: t.s.b_time, crossed: t.s.crossed, filter: t.s.filter, gap: t.s.gap, entry: t.entry, sl: t.sl, target: t.target, R: r2(t.R), pts: r2(t.pts), r_mult: r2(t.pts / t.R) } as Record<string, unknown> };
          const oIn = closeAt(oc, day, t.s.entrySlot), oOut = closeAt(oc, day, t.exit >= "15:15" ? "15:14" : t.exit);
          if (oIn == null || oOut == null) { rows.push({ ...row, reason: "no option prices" }); continue; }
          const inP = oIn + 1, outP = Math.max(0.05, oOut - 1), ch = legCharges(inP * LOT, "BUY").total + legCharges(outP * LOT, "SELL").total;
          rows.push({ ...row, entry_value: r2(inP), exit_value: r2(outP), pnl_rs: Math.round((outP - inP) * LOT - ch), extra: { ...row.extra, charges: Math.round(ch) } });
        }
      }
    }
    if (body.set !== "brk") for (const day of days) {
      const prev = dd.filter((d) => d < day).pop(); if (!prev) continue;
      const lv = { ...computeLevels(dailies[prev], s.no_trade_band), based_on: prev }, oneMin = byDay.get(day)!;
      const bias = morningBias(oneMin, lv).bias, orr = openingRange(oneMin), levels = dayLevels(lv, orr.h, orr.l);
      const exp0 = pickExpiry(day, up.expiries, prevTrading);
      const exp = exp0 && exp0 <= addDays(day, 16) ? exp0 : null; // no option data that far back → Nifty points only
      const state = Object.fromEntries(VARIANTS.map((v) => [v.name, { busy: "00:00", n: 0 }]));
      const idxs = c15.map((c, i) => (candleDate(c.t) === day ? i : -1)).filter((i) => i >= 0);
      for (const i of idxs) {
        const bSlot = candleSlot(c15[i].t), close = toMin(bSlot) + 15;
        const ev = evaluateSetup(c15.slice(0, i + 1), e20.slice(0, i + 1), e50.slice(0, i + 1), lv, s);
        if (ev.kind === "none") continue;
        const st = ev.setup;
        for (const v of VARIANTS) {
          const sv = state[v.name], base = { test: `${PREFIX}${v.name}`, date: day, expiry: exp, side: st.side, extra: { b_time: bSlot, trigger: st.trigger, bias } as Record<string, unknown> };
          const skip = (reason: string) => rows.push({ ...base, status: "SKIPPED", reason });
          if (close < toMin(v.win[0]) || close > toMin(v.win[1])) continue; // outside this variant's window: not a setup for it
          if (v.bias && bias !== (st.side === "CE" ? "UP" : "DOWN")) { skip(bias ? "against the 09:20 bias" : "no 09:20 bias"); continue; }
          if (sv.n >= v.max) { skip("max trades for the day"); continue; }
          if (bSlot < sv.busy) { skip("previous trade still open"); continue; }
          let ex: { entry: string; exit: string; price: number; status: string } | null, plan: { sl: number; target: number; R: number };
          if (v.kind === "CUR" || v.kind === "A") {
            const p = planFor("B", st.side, st.trigger, st.sl, st.b, at[i], lv, s);
            if (typeof p === "string") { skip(p); continue; }
            plan = p;
            ex = v.kind === "CUR" ? simulateExit(st.side, st.trigger, p, oneMin, st.bClose, st.validUntil) : simulateHold(st.side, st.trigger, p, oneMin, st.bClose, st.validUntil, v.a!);
          } else {
            const p = planV2(st.side, st.trigger, st.b, levels, v.o!);
            if (typeof p === "string") { skip(p); continue; }
            plan = p; ex = simulateV2(st.side, st.trigger, p, oneMin, st.bClose, st.validUntil, v.o!);
            base.extra = { ...base.extra, sl_at: p.slName, target_at: p.tgName };
          }
          if (!ex) { rows.push({ ...base, status: "CANCELLED", reason: "trigger not hit" }); continue; }
          if (v.split) {
            const sp = simulateSplit(st.side, st.trigger, plan, oneMin, st.bClose, st.validUntil, v.a!.hold!)!;
            const [l1, l2] = sp.legs, pt = (x: number) => (st.side === "CE" ? 1 : -1) * (x - st.trigger);
            sv.n++; sv.busy = l2.exit;
            base.extra = { ...base.extra, sl: plan.sl, target: plan.target, R: plan.R, pts: r2(pt(l1.price) + pt(l2.price)), lot1: l1.status, lot2: l2.status, lots: 2 };
            const row = { ...base, status: `${l1.status}/${l2.status}`, entry_time: sp.entry, exit_day: day, exit_time: l2.exit };
            const strike = atmStrike(st.trigger), key = exp ? await up.key(exp, strike, st.side) : null, oc = key ? await up.opt(key, day, exp!) : [];
            const cl = (m: string) => closeAt(oc, day, m >= "15:15" ? "15:14" : m), pi = cl(sp.entry), p1 = cl(l1.exit), p2 = cl(l2.exit);
            if (pi == null || p1 == null || p2 == null) { rows.push({ ...row, reason: "no option prices" }); continue; }
            const inP = pi + 0.5, outs = [p1, p2].map((x) => Math.max(0.05, x - 0.5));
            const ch = legCharges(inP * LOT * 2, "BUY").total + outs.reduce((a, x) => a + legCharges(x * LOT, "SELL").total, 0);
            rows.push({ ...row, legs: { strike, key }, entry_value: r2(inP), exit_value: r2((outs[0] + outs[1]) / 2), pnl_rs: Math.round((outs[0] + outs[1] - 2 * inP) * LOT - ch), extra: { ...base.extra, charges: Math.round(ch) } });
            continue;
          }
          sv.n++; sv.busy = ex.exit;
          const pts = r2((st.side === "CE" ? 1 : -1) * (ex.price - st.trigger));
          base.extra = { ...base.extra, sl: plan.sl, target: plan.target, R: plan.R, pts, r_mult: r2(pts / plan.R) };
          if (!exp) { rows.push({ ...base, status: ex.status, entry_time: ex.entry, exit_day: day, exit_time: ex.exit, reason: "no expiry data" }); continue; }
          const strike = atmStrike(st.trigger) - (st.side === "CE" ? 50 : -50) * (v.itm ?? 0), key = await up.key(exp, strike, st.side);
          const oc = key ? await up.opt(key, day, exp) : [];
          const exitMin = ex.exit >= "15:15" ? "15:14" : ex.exit;
          const oIn = closeAt(oc, day, ex.entry), oOut = closeAt(oc, day, exitMin);
          if (oIn == null || oOut == null) { rows.push({ ...base, status: ex.status, entry_time: ex.entry, exit_day: day, exit_time: ex.exit, reason: "no option prices", legs: { strike, key } }); continue; }
          const inP = oIn + 0.5, outP = Math.max(0.05, oOut - 0.5);
          const charges = legCharges(inP * LOT, "BUY").total + legCharges(outP * LOT, "SELL").total;
          rows.push({ ...base, status: ex.status, entry_time: ex.entry, exit_day: day, exit_time: ex.exit, legs: { strike, key }, entry_value: r2(inP), exit_value: r2(outP),
            pnl_rs: Math.round((outP - inP) * LOT - charges), extra: { ...base.extra, charges: Math.round(charges) } });
        }
      }
    }
    const del = await db.from("option_bt").delete().like("test", `${PREFIX.slice(0, -1)}\\_%`).gte("date", from).lte("date", to);
    if (del.error) throw new Error(del.error.message);
    for (let k = 0; k < rows.length; k += 500) { const ins = await db.from("option_bt").insert(rows.slice(k, k + 500)); if (ins.error) throw new Error(ins.error.message); }
    const sum: Record<string, { n: number; pnl: number; win: number }> = {};
    for (const r of rows) if (r.pnl_rs != null) { const x = (sum[r.test as string] ??= { n: 0, pnl: 0, win: 0 }); x.n++; x.pnl += r.pnl_rs as number; if ((r.pnl_rs as number) > 0) x.win++; }
    return json({ from, to, days: days.length, rows: rows.length, sum });
  } catch (e) { return json({ error: (e as Error).message, rows: rows.length }, 500); }
});
