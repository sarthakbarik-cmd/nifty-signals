// Edge Function `popbt` — research only (owner 24 Dec 2026): popular intraday strategies (ORB, previous-day high/low,
// pivot levels, VWAP pullback, Supertrend) with their OWN stops and targets — rules in _shared/popbt.ts. Signals on
// Nifty 50, trades priced with REAL expired ATM option candles (Upstox, read-only GETs). No orders, no alerts.
// Auth: scheduler secret. Body: {"from":"2026-01-01","to":"2026-01-31"} → rows in option_bt (test = pop_<STRAT>).
// Optional: "strats":["ST","ORB30"], "itm":[0,1,2] (strikes in the money), "cap":2000 (daily loss cap ₹) → test = pop_<STRAT>_I<n>_C<cap>.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { candleSlot } from "../_shared/time.ts";
import { openAt } from "../_shared/emax.ts";
import { atmStrike, LOT, pickExpiry } from "../_shared/optbt.ts";
import { adx, type Bar, bars5, barsN, type Day, dayPlans, exitFixed, mcIndicators, mcPlans, type VBar, entryMinute, EXTRA, exitMinute, fisher, hhmm, STRATS, supertrendFull } from "../_shared/popbt.ts";
import { researchToken } from "../_shared/research_token.ts";
import { type L2Cfg, simulateL2, type SimTrade } from "../_shared/l2sim.ts";
import { dipBuy, dipExit, lateSide } from "../_shared/ideas.ts";
import { legCharges } from "../_shared/practice.ts";
import { type Cand, type DBar, deltaFromPrice, type Leg, pickWing, walkIC } from "../_shared/ic.ts";

const COST = 80, SLIP = 1; // ₹ charges per round trip, points of slippage per side
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const wd = (d: string) => (new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay() + 6) % 7;
const minute = (t: string) => +t.slice(11, 13) * 60 + +t.slice(14, 16) - 555;

function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}

class Up {
  constructor(private token: string) {}
  async get(path: string): Promise<any> {
    for (let a = 0; a < 6; a++) {
      if (a) await new Promise((r) => setTimeout(r, 2000 * 2 ** (a - 1))); // 2, 4, 8, 16, 32 s (Upstox 429 needs time)
      const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${this.token}` } });
      const t = await r.text();
      if (r.status === 429 || r.status >= 500) continue;
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${path.slice(0, 120)}: ${t.slice(0, 160)}`);
      return JSON.parse(t);
    }
    throw new Error(`Upstox retry limit ${path.slice(0, 120)}`);
  }
  candles(raw: any[][] | undefined): Candle[] {
    return (raw ?? []).map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4] })).sort((a, b) => a.t.localeCompare(b.t));
  }
  async expiries(): Promise<string[]> { return (await this.get(`/v2/expired-instruments/expiries?instrument_key=${enc("NSE_INDEX|Nifty 50")}`)).data ?? []; }
  private cc = new Map<string, any[]>();
  async key(expiry: string, strike: number, type: "CE" | "PE"): Promise<string | null> {
    if (!this.cc.has(expiry)) this.cc.set(expiry, (await this.get(`/v2/expired-instruments/option/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=${expiry}`)).data ?? []);
    return this.cc.get(expiry)!.find((x) => Number(x.strike_price) === strike && x.instrument_type === type)?.instrument_key ?? null;
  }
  private oc = new Map<string, Candle[]>();
  async opt(key: string, day: string): Promise<Candle[]> {
    const k = `${key}@${day}`;
    // owner 25 Dec 2026: a contract-day Upstox keeps failing on → no price for that trade (SKIPPED), not a failed month
    if (!this.oc.has(k)) this.oc.set(k, this.candles((await this.get(`/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${day}/${day}`).catch(() => ({})) as any).data?.candles));
    return this.oc.get(k)!;
  }
  /** Daily candles of an expired contract over a range (owner 25 Dec 2026, iron condor hold). */
  async optDays(key: string, from: string, to: string): Promise<{ d: string; o: number; h: number; l: number; c: number }[]> {
    const r = (await this.get(`/v2/expired-instruments/historical-candle/${enc(key)}/day/${to}/${from}`).catch(() => ({}))) as any;
    return this.candles(r.data?.candles).map((k) => ({ d: k.t.slice(0, 10), o: k.o, h: k.h, l: k.l, c: k.c }));
  }
  private fk = new Map<string, string | null>();
  async futKey(expiry: string): Promise<string | null> {
    if (!this.fk.has(expiry)) this.fk.set(expiry, ((await this.get(`/v2/expired-instruments/future/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=${expiry}`)).data ?? [])[0]?.instrument_key ?? null);
    return this.fk.get(expiry)!;
  }
  private fc = new Map<string, { i: number; o: number; h: number; l: number; c: number; v: number }[]>();
  /** 1-min futures bars with volume for one day (i = minutes since 09:15). */
  async fut1m(key: string, day: string) {
    const k = `${key}@${day}`;
    if (!this.fc.has(k)) {
      const raw: any[][] = ((await this.get(`/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${day}/${day}`).catch(() => ({}))) as any).data?.candles ?? [];
      this.fc.set(k, raw.map((x) => ({ i: minute(String(x[0])), o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] || 0 })).filter((b) => b.i >= 0 && b.i <= 374).sort((a, b) => a.i - b.i));
    }
    return this.fc.get(k)!;
  }
  async nifty1m(from: string, to: string): Promise<Candle[]> {
    const out: Candle[] = [];
    for (let s = from; s <= to; s = addDays(s, 28)) {
      const e = addDays(s, 27) < to ? addDays(s, 27) : to;
      out.push(...this.candles((await this.get(`/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/minutes/1/${e}/${s}`)).data?.candles));
    }
    return out;
  }
}

/** owner 25 Dec 2026: does the long-lived read-only Analytics token reach the data our research uses?
 *  Returns HTTP status and row counts only, never the token. */
async function analyticsCheck(): Promise<Record<string, unknown>> {
  const t = Deno.env.get("UPSTOX_ANALYTICS_TOKEN")?.trim();
  if (!t) return { token_found: false };
  const call = async (path: string) => {
    const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${t}` } });
    const j = await r.json().catch(() => ({})) as any;
    const d = j?.data;
    return { status: r.status, rows: Array.isArray(d) ? d.length : Array.isArray(d?.candles) ? d.candles.length : null, error: j?.errors?.[0]?.message ?? null };
  };
  const nifty = `/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/minutes/1/2025-06-13/2025-06-13`;
  const expiries = await call(`/v2/expired-instruments/expiries?instrument_key=${enc("NSE_INDEX|Nifty 50")}`);
  const contracts = await call(`/v2/expired-instruments/option/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=2025-06-19`);
  let option: unknown = "skipped (no contracts)";
  if (contracts.status === 200) {
    const r = await fetch(`https://api.upstox.com/v2/expired-instruments/option/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=2025-06-19`, { headers: { Accept: "application/json", Authorization: `Bearer ${t}` } });
    const key = ((await r.json()).data ?? []).find((c: any) => c.strike_price === 24800 && c.instrument_type === "CE")?.instrument_key;
    option = key ? await call(`/v2/expired-instruments/historical-candle/${enc(key)}/1minute/2025-06-13/2025-06-13`) : "no 24800 CE found";
  }
  return { token_found: true, nifty_1min: await call(nifty), expiries, option_contracts: contracts, expired_option_1min: option };
}

/** owner 25 Dec 2026: replay the owner's FIRST real trade of each day with the one-trade 2-lot exit plan (and variants).
 *  Saved data only (trade_shadow, trade_candles, candles_1m, levels); no Upstox calls, no writes. */
// deno-lint-ignore no-explicit-any
async function l2Sim(db: any, body: Record<string, any>) {
  const { data: ts } = await db.from("trade_shadow").select("date, seq, symbol, instrument_token, entry_time, entry, you").eq("status", "OK").order("date").order("entry_time");
  const first = new Map<string, any>(); for (const t of ts ?? []) if (!first.has(t.date)) first.set(t.date, t);
  const trades: (SimTrade & { you1: number })[] = [];
  for (const t of first.values()) {
    const [{ data: oc }, { data: nc }, { data: lv }] = await Promise.all([
      db.from("trade_candles").select("candles").eq("date", t.date).eq("instrument_token", t.instrument_token).maybeSingle(),
      db.from("candles_1m").select("candles").eq("date", t.date).eq("instrument", "NSE_INDEX|Nifty 50").maybeSingle(),
      db.from("levels").select("*").eq("date", t.date).maybeSingle()]);
    if (!oc?.candles || !nc?.candles || !lv) continue;
    trades.push({ date: t.date, side: String(t.symbol).endsWith("CE") ? "CE" : "PE", entryHHMM: t.entry_time, entry: +t.entry, opt: oc.candles, nifty: nc.candles, levels: lv, you1: +(t.you?.rs ?? 0) });
  }
  const base: L2Cfg = { name: "L2", lots: 2, lot: 65, levelStop: true, buffer: 5, gap: 10, capRs: 2000, ctc: "level", ctcPts: 15, partial: true,
    trail: "levels", thetaMin: null, oiLevels: false, slip: 0.5, endHHMM: "15:14" };
  const run = (cfg: L2Cfg) => {
    const rs = trades.map((t) => simulateL2(t, cfg)).filter((x) => x != null);
    let cum = 0, peak = 0, dd = 0; for (const r of rs) { cum += r!.rs; peak = Math.max(peak, cum); dd = Math.min(dd, cum - peak); }
    return { name: cfg.name, n: rs.length, total: cum, wins: rs.filter((r) => r!.rs > 0).length, worst: Math.min(...rs.map((r) => r!.rs)), best: Math.max(...rs.map((r) => r!.rs)), maxdd: dd, ctc: rs.filter((r) => r!.ctc).length };
  };
  const combos: L2Cfg[] = [];
  for (const capRs of [1500, 2000, null]) for (const levelStop of [true, false]) {
    if (!levelStop && capRs == null) continue;
    for (const [ctc, ctcPts] of [["level", 0], ["opt", 10], ["opt", 15], ["opt", 20]] as const) for (const partial of [true, false])
      for (const trail of ["levels", "hold"] as const) for (const thetaMin of [null, 30, 45]) for (const oiLevels of [false, true])
        combos.push({ ...base, capRs, levelStop, ctc, ctcPts, partial, trail, thetaMin, oiLevels,
          name: `${levelStop ? "lvlstop" : "nolvl"}+cap${capRs ?? "none"}|ctc:${ctc === "level" ? "level" : "+" + ctcPts}|${partial ? "book1" : "both"}|${trail}|theta:${thetaMin ?? "no"}|${oiLevels ? "oi" : "nooi"}` });
  }
  const all = combos.map(run).sort((a, b) => b.total - a.total);
  const detail = trades.map((t) => ({ ...simulateL2(t, base), you_2lots: 2 * t.you1 }));
  const named = (label: string, over: Partial<L2Cfg>) => ({ label, ...run({ ...base, ...over, name: label }) });
  return {
    trades: trades.length, you_first_2lots: trades.reduce((a, t) => a + 2 * t.you1, 0),
    base: named("BASE: level stop + ₹2,000 cap, cost-to-cost at next level, book 1, trail levels", {}),
    key: [
      named("same, no partial (both lots to cost)", { partial: false }),
      named("same, hold lot 2 (no trail) after cost", { trail: "hold" }),
      named("same, theta 45 min", { thetaMin: 45 }),
      named("same, cap ₹1,500", { capRs: 1500 }),
      named("cap only ₹2,000 (no level stop)", { levelStop: false }),
      named("cost-to-cost at option +15", { ctc: "opt", ctcPts: 15 }),
      named("with OI-wall levels", { oiLevels: true }),
    ],
    extra: (Array.isArray(body.configs) ? body.configs : []).map((o: Record<string, unknown>) => named(String(o.label ?? JSON.stringify(o)), o as Partial<L2Cfg>)),
    top10: all.slice(0, 10), bottom3: all.slice(-3), combos: all.length,
    median: all[Math.floor(all.length / 2)].total, positive: all.filter((x) => x.total > 0).length, detail,
  };
}

Deno.serve(async (req) => {
  const db = admin();
  const { data: okSecret } = await db.rpc("srv_check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!okSecret) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  if (body.check === "analytics") return json(await analyticsCheck());
  if (body.sim === "L2") return json(await l2Sim(db, body));
  if (body.sim === "IC") return json(await ironCondor(db, String(body.month)));
  if (body.sim === "LATE") return json(await lateDay(db, String(body.from), String(body.to), !!body.index));
  if (body.sim === "DIP") return json(await dip(db, String(body.from), String(body.to), !!body.index));
  if (body.sim === "BIAS920") { // owner 25 Dec 2026: how often was the 09:20 CPR bias right? (Nifty only, read-only)
    const t = await researchToken(db); if (!t) return json({ error: "no token" }, 412);
    const up = new Up(t);
    const c1 = await up.nifty1m(String(body.from), String(body.to));
    const byDay = new Map<string, Bar[]>();
    for (const c of c1) { const m = minute(c.t); if (m < 0 || m > 374) continue; const d = c.t.slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push({ i: m, o: c.o, h: c.h, l: c.l, c: c.c }); }
    const ds = [...byDay.keys()].sort(); const rows: Record<string, unknown>[] = [];
    for (let n = 1; n < ds.length; n++) {
      const pb = byDay.get(ds[n - 1])!.sort((a, b) => a.i - b.i), b = byDay.get(ds[n])!.sort((a, b) => a.i - b.i);
      if (pb.length < 300 || b.length < 300) continue;
      const H = Math.max(...pb.map((x) => x.h)), L = Math.min(...pb.map((x) => x.l)), C = pb[pb.length - 1].c;
      const P = (H + L + C) / 3; let bc = (H + L) / 2, tc = 2 * P - bc; if (bc > tc) [bc, tc] = [tc, bc];
      const k920 = b.find((x) => x.i >= 5); if (!k920) continue;
      const p = k920.o, bias = p >= bc && p <= tc ? "none" : p >= C - 20 && p <= C + 20 ? "none" : p > tc ? "bull" : "bear";
      const at = (i: number) => (b.filter((x) => x.i <= i).pop() ?? b[b.length - 1]).c;
      const after = b.filter((x) => x.i >= 5 && x.i <= 360);
      rows.push({ d: ds[n], bias, w: Math.round((tc - bc) / p * 10000) / 100, m11: Math.round(at(105) - p), m1515: Math.round(at(360) - p),
        up: Math.round(Math.max(...after.map((x) => x.h)) - p), dn: Math.round(p - Math.min(...after.map((x) => x.l))) });
    }
    return json({ days: rows.length, rows });
  }
  if (body.check === "futures") {
    const t = await researchToken(db); if (!t) return json({ error: "no token" }, 412);
    const g = async (path: string) => { const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${t}` } }); return { status: r.status, j: await r.json().catch(() => ({})) as any }; };
    const out: Record<string, unknown> = {};
    for (const ex of [String(body.expiry ?? "2025-06-26")]) {
      const c = await g(`/v2/expired-instruments/future/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=${ex}`);
      const fut = (c.j?.data ?? [])[0];
      out[ex] = { contract_status: c.status, n: (c.j?.data ?? []).length, key: fut?.instrument_key ?? null, err: c.j?.errors?.[0]?.message ?? null };
      if (fut?.instrument_key) {
        const day = String(body.day ?? "2025-06-13");
        const h = await g(`/v2/expired-instruments/historical-candle/${enc(fut.instrument_key)}/1minute/${day}/${day}`);
        const cs = h.j?.data?.candles ?? [];
        (out[ex] as any).candles = { status: h.status, rows: cs.length, sample: cs.slice(0, 2) };
      }
    }
    return json(out);
  }
  const from = String(body.from), to = String(body.to);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from || addDays(from, 40) < to) {
    return json({ error: "from/to must be dates, at most 40 days apart" }, 400);
  }
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  const up = new Up(token as string);
  try {
    const { data: hol } = await db.from("app_config").select("value").eq("key", "holidays").maybeSingle();
    const holidays = new Set<string>((hol?.value?.dates ?? []) as string[]);
    const expiries = (await up.expiries()).sort();
    const isTrading = (d: string) => (wd(d) < 5 && !holidays.has(d)) || expiries.includes(d);
    const prevTrading = (d: string) => { let p = addDays(d, -1); while (!isTrading(p)) p = addDays(p, -1); return p; };

    // Nifty days (with 3 weeks of warm-up for Supertrend and the previous day)
    const c1 = await up.nifty1m(addDays(from, -21), to);
    const byDay = new Map<string, Bar[]>();
    for (const c of c1) { const m = minute(c.t); if (m < 0 || m > 374) continue; const d = c.t.slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push({ i: m, o: c.o, h: c.h, l: c.l, c: c.c }); }
    const days: Day[] = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, bars]) => ({ date, bars: bars.sort((a, b) => a.i - b.i) }));
    const stBars: (Bar & { d: string })[] = days.flatMap((d) => bars5(d).map((b) => ({ ...b, d: d.date })));
    const sf = supertrendFull(stBars), st = { bars: stBars, dir: sf.dir, line: sf.line, fish: fisher(stBars), adx: adx(stBars) };

    // Variants: which strategies, how deep in the money (strikes), and an optional daily loss cap in ₹ (checked every
    // minute on the open trade, like the guard; once hit, that strategy stops for the day). Default = the original run.
    const strats: string[] = Array.isArray(body.strats) ? body.strats.filter((x: string) => ([...STRATS, ...EXTRA] as string[]).includes(x)) : [...STRATS];
    const itms: number[] = Array.isArray(body.itm) ? body.itm.map(Number).filter((x: number) => x >= 0 && x <= 3) : [0];
    // "caps":[0,2000] runs several cap settings in one call (same data, half the Upstox calls); "cap" still works
    const caps: number[] = Array.isArray(body.caps) ? body.caps.map((x: unknown) => Math.max(0, Number(x) || 0)) : [Math.max(0, Number(body.cap ?? 0))];
    const name = (strat: string, itm: number, cap: number) => (itms.length === 1 && itms[0] === 0 && !cap && caps.length === 1 ? `pop_${strat}` : `pop_${strat}_I${itm}${cap ? `_C${cap}` : ""}`);
    // owner 25 Dec 2026: exit variants on the OPTION price (points): S20T50 · S20 · T50 · NONE · LVL (S20 + the plan's Nifty level target)
    const exitsV: string[] = Array.isArray(body.exits) ? body.exits.map(String).filter((v: string) => ["S20T50", "S20", "T50", "NONE", "LVL"].includes(v)) : [];
    const names = exitsV.length ? strats.flatMap((s) => exitsV.map((v) => `pop_${s}_${v}`)) : strats.flatMap((s) => itms.flatMap((i) => caps.map((c) => name(s, i, c))));

    const rows: Record<string, unknown>[] = [];
    for (let n = 1; n < days.length; n++) {
      const day = days[n];
      if (day.date < from || day.date > to) continue;
      const ctx = { prev: days[n - 1], day, b5: bars5(day), st };
      const expiry = pickExpiry(day.date, expiries, prevTrading);
      for (const strat of strats) {
        let plans;
        if (strat === "MC" || strat === "MCN") {
          // current-month future (rolls to next month ON its expiry day); series = 2 previous trading days + today
          // futures expiry = the latest option expiry of the month that has a futures contract (a later weekly can exist)
          let fkey: string | null = null;
          for (const mon of [...new Set(expiries.filter((e) => e > day.date).map((e) => e.slice(0, 7)))].slice(0, 2)) {
            for (const e of expiries.filter((x) => x.startsWith(mon) && x > day.date).reverse()) { fkey = await up.futKey(e); if (fkey) break; }
            if (fkey) break;
          }
          if (!fkey) continue;
          const ds = [days[n - 2]?.date, days[n - 1]?.date, day.date].filter(Boolean) as string[];
          const fb: VBar[] = [];
          let f1: Bar[] = [];
          for (const d of ds) {
            const m1 = await up.fut1m(fkey, d);
            if (d === day.date) f1 = m1;
            // 3-min bars with summed volume
            for (const b of m1) {
              const k = Math.floor(b.i / 3), cur = fb[fb.length - 1];
              if (cur && cur.d === d && Math.floor(cur.i / 3) === k) { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.i = b.i; cur.v += b.v; }
              else fb.push({ ...b, d });
            }
          }
          if (f1.length < 300) continue;
          plans = mcPlans(strat, day, f1, fb, mcIndicators(fb));
        } else plans = dayPlans(strat, ctx);
        if (exitsV.length) {
          for (const { plan, exit } of plans) for (const v of exitsV) {
            const test = `pop_${strat}_${v}`;
            if (v === "LVL" && plan.target == null) continue;
            const ex = v === "LVL" ? exitFixed(day, plan, entryMinute(plan)) : exit;
            const base = { test, date: day.date, side: plan.side, entry_time: hhmm(entryMinute(plan)), exit_day: day.date,
              extra: { spot_in: plan.spot, target: plan.target, variant: v } as Record<string, unknown> };
            if (!expiry) { rows.push({ ...base, status: "SKIPPED", reason: "no expired-contract data" }); continue; }
            const strike = atmStrike(plan.spot), key = await up.key(expiry, strike, plan.side);
            if (!key) { rows.push({ ...base, status: "SKIPPED", reason: `strike ${strike} not listed` }); continue; }
            const oc = await up.opt(key, day.date);
            const inMin = hhmm(entryMinute(plan)), ein = openAt(oc, day.date, inMin);
            if (ein == null) { rows.push({ ...base, status: "SKIPPED", reason: "no option price" }); continue; }
            const entry = ein + SLIP, sl = v === "S20T50" || v === "S20" || v === "LVL" ? entry - 20 : null, tg = v === "S20T50" || v === "T50" ? entry + 50 : null;
            let outMin = hhmm(exitMinute(ex)), status: string = ex.reason, px: number | null = null;
            for (const k of oc) {
              const m = candleSlot(k.t);
              if (k.t.slice(0, 10) !== day.date || m <= inMin || m >= outMin) continue;
              if (sl != null && k.l <= sl) { px = Math.min(k.o, sl) - SLIP; outMin = m; status = "STOP"; break; }
              if (tg != null && k.h >= tg) { px = Math.max(k.o, tg); outMin = m; status = "TARGET"; break; }
            }
            if (px == null) { const eo = openAt(oc, day.date, outMin); if (eo == null) { rows.push({ ...base, status: "SKIPPED", reason: "no option price" }); continue; } px = eo - SLIP; }
            const exitPx = Math.max(px, 0), pnl = Math.round((exitPx - entry) * LOT - COST);
            rows.push({ ...base, expiry, status, exit_time: outMin, legs: { buy: { strike, key } }, entry_value: entry, exit_value: exitPx, pnl_rs: pnl });
          }
          continue;
        }
        for (const cap of caps) for (const itm of itms) {
          let dayPnl = 0, stopped = false;
          for (const { plan, exit } of plans) {
            const base = { test: name(strat, itm, cap), date: day.date, side: plan.side, entry_time: hhmm(entryMinute(plan)), exit_day: day.date,
              extra: { spot_in: plan.spot, spot_out: exit.spot, stop: plan.stop, target: plan.target, itm, nifty_pts: Math.round((plan.side === "CE" ? 1 : -1) * (exit.spot - plan.spot) * 100) / 100 } as Record<string, unknown> };
            if (stopped) { rows.push({ ...base, status: "SKIPPED", reason: "daily loss cap hit" }); continue; }
            if (!expiry) { rows.push({ ...base, status: "SKIPPED", reason: "no expired-contract data" }); continue; }
            const strike = atmStrike(plan.spot) + (plan.side === "CE" ? -1 : 1) * 50 * itm, key = await up.key(expiry, strike, plan.side);
            if (!key) { rows.push({ ...base, status: "SKIPPED", reason: `strike ${strike} not listed` }); continue; }
            const oc = await up.opt(key, day.date);
            const inMin = hhmm(entryMinute(plan));
            let outMin = hhmm(exitMinute(exit)), status: string = exit.reason;
            const ein = openAt(oc, day.date, inMin);
            if (ein == null) { rows.push({ ...base, status: "SKIPPED", reason: "no option price" }); continue; }
            const entry = ein + SLIP;
            if (cap) { // running loss check on the option's 1-min lows; exit at the next minute's open
              for (const k of oc) {
                const m = candleSlot(k.t);
                if (k.t.slice(0, 10) !== day.date || m < inMin || m >= outMin) continue;
                if (dayPnl + (k.l - SLIP - entry) * LOT - COST <= -cap) {
                  const [hh, mm] = m.split(":").map(Number), nx = hh * 60 + mm + 1;
                  outMin = `${String(Math.floor(nx / 60)).padStart(2, "0")}:${String(nx % 60).padStart(2, "0")}`; status = "CAP"; break;
                }
              }
            }
            const eout = openAt(oc, day.date, outMin);
            if (eout == null) { rows.push({ ...base, status: "SKIPPED", reason: "no option price" }); continue; }
            const exitPx = Math.max(eout - SLIP, 0), pnl = Math.round((exitPx - entry) * LOT - COST);
            dayPnl += pnl; if (cap && (status === "CAP" || dayPnl <= -cap)) stopped = true;
            rows.push({ ...base, expiry, status, exit_time: outMin, legs: { buy: { strike, key } }, entry_value: entry, exit_value: exitPx, pnl_rs: pnl });
          }
        }
      }
    }
    const del = await db.from("option_bt").delete().in("test", names).gte("date", from).lte("date", to);
    if (del.error) throw new Error(del.error.message);
    for (let i = 0; i < rows.length; i += 500) { const ins = await db.from("option_bt").insert(rows.slice(i, i + 500)); if (ins.error) throw new Error(ins.error.message); }
    const summary: Record<string, { trades: number; wins: number; pnl: number; skipped: number }> = {};
    for (const r of rows) {
      const s = (summary[r.test as string] ??= { trades: 0, wins: 0, pnl: 0, skipped: 0 });
      if (r.status === "SKIPPED") { s.skipped++; continue; }
      s.trades++; s.pnl += r.pnl_rs as number; if ((r.pnl_rs as number) > 0) s.wins++;
    }
    await db.from("logs").insert({ job: "popbt", level: "info", message: `popbt ${from}..${to}: ${rows.length} rows`, data: summary });
    return json({ from, to, summary });
  } catch (e) {
    await db.from("logs").insert({ job: "popbt", level: "error", message: `popbt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});

/** owner 25 Dec 2026: monthly Nifty iron condor (Dhan video) for the month `YYYY-MM`, rules in RESEARCH_QUEUE.md.
 *  Entry 09:30 on the month's first trading day; expiry = first monthly expiry ≥ entry + 35 days; sell ≈0.30Δ CE/PE,
 *  buy ≈0.16Δ wings (100-point strikes); exits: 65% of credit (close), stop (LEG: a short at 2.25× entry intraday ·
 *  NET: loss = credit at a close), time = last trading day ≤ expiry − 8. 1 lot (65), ±1 pt per leg, real charges. */
async function ironCondor(db: ReturnType<typeof admin>, month: string) {
  const t = await researchToken(db); if (!t) return { error: "no token" };
  const up = new Up(t), first = `${month}-01`;
  const n1 = await up.nifty1m(first, addDays(first, 9));
  const day = n1.map((k) => k.t.slice(0, 10)).find((d) => wd(d) < 5); if (!day) return { month, error: "no trading day" }; // skip weekend special sessions (Budget)
  const S = n1.find((k) => k.t.slice(0, 10) === day && minute(k.t) >= 15)?.o; if (!S) return { month, error: "no 09:30 spot" };
  // monthly = the latest expiry in the first month whose last expiry is ≥ entry + 35 days AND that has prices on the entry
  // day (e.g. 30 Apr 2025 is listed but empty; the real April monthly was 24 Apr)
  const all = (await up.expiries()).sort(), S0 = Math.round(S / 100) * 100;
  const months = [...new Set(all.map((e) => e.slice(0, 7)))].filter((m) => all.filter((e) => e.startsWith(m)).pop()! >= addDays(day, 35));
  let expiry: string | undefined;
  for (const m of months.slice(0, 2)) {
    for (const e of all.filter((x) => x.startsWith(m) && x >= addDays(day, 28)).reverse()) {
      const k = await up.key(e, S0, "CE");
      if (k && (await up.opt(k, day)).length) { expiry = e; break; }
    }
    if (expiry) break;
  }
  const tests = ["pop_IC_LEG", "pop_IC_NET"];
  const base = { date: day, entry_time: "09:30", side: "IC" };
  const save = async (rows: Record<string, unknown>[]) => {
    await db.from("option_bt").delete().in("test", tests).eq("date", day);
    const ins = await db.from("option_bt").insert(rows); if (ins.error) throw new Error(ins.error.message);
  };
  if (!expiry) { await save(tests.map((test) => ({ ...base, test, status: "SKIPPED", reason: "expiry not expired yet / no data" }))); return { month, day, skipped: "no expiry" }; }
  const T = (Date.parse(`${expiry}T10:00:00Z`) - Date.parse(`${day}T04:00:00Z`)) / (365 * 864e5);
  const atm = Math.round(S / 100) * 100, cands: Record<"CE" | "PE", Cand[]> = { CE: [], PE: [] };
  for (const type of ["CE", "PE"] as const) {
    for (let k = 1, miss = 0; k <= 30 && miss < 3; k++) {
      const strike = type === "CE" ? atm + 100 * k : atm - 100 * k, key = await up.key(expiry, strike, type);
      if (!key) { miss++; continue; }
      const px = openAt(await up.opt(key, day), day, "09:30"); if (px == null) { miss++; continue; } // no trade at 09:30 → try the next strike
      if (px <= 0.5) break; miss = 0;
      const delta = deltaFromPrice(px, S, strike, T, type); if (delta == null) continue;
      cands[type].push({ strike, px, delta, key });
      if (delta < 0.10) break;
    }
  }
  const ce = pickWing(cands.CE, "CE"), pe = pickWing(cands.PE, "PE");
  if (!ce || !pe) { await save(tests.map((test) => ({ ...base, test, expiry, status: "SKIPPED", reason: "strikes not found" }))); return { month, day, skipped: "strikes", cands, expiry, S, atm, dbg: await (async () => { const k = await up.key(expiry, atm + 500, "CE"); return { key: k, n: k ? (await up.opt(k, day)).length : -1, sample: k ? (await up.opt(k, day)).slice(0, 2) : null, exp: (await up.expiries()).filter((e) => e.slice(0, 7) >= day.slice(0, 7)).slice(0, 12) }; })() }; }
  const legs: Leg[] = [
    { key: ce.short.key, strike: ce.short.strike, type: "CE", side: "S", entry: ce.short.px - SLIP },
    { key: ce.long.key, strike: ce.long.strike, type: "CE", side: "B", entry: ce.long.px + SLIP },
    { key: pe.short.key, strike: pe.short.strike, type: "PE", side: "S", entry: pe.short.px - SLIP },
    { key: pe.long.key, strike: pe.long.strike, type: "PE", side: "B", entry: pe.long.px + SLIP },
  ];
  const credit = legs.reduce((a, l) => a + (l.side === "S" ? l.entry : -l.entry), 0);
  const width = Math.max(ce.long.strike - ce.short.strike, pe.short.strike - pe.long.strike);
  const rr = Math.round(((width - credit) / credit) * 100) / 100;
  const days = new Map<string, DBar[]>();
  for (const l of legs) days.set(l.key, await up.optDays(l.key, day, expiry));
  const tradeDays = [...new Set([...days.values()].flat().map((b) => b.d))].sort();
  const exitDay = tradeDays.filter((d) => d <= addDays(expiry, -8)).pop() ?? tradeDays[tradeDays.length - 1];
  const intraday = async (d: string) => new Map(await Promise.all(legs.map(async (l) => [l.key, await up.opt(l.key, d)] as const)));
  const rows: Record<string, unknown>[] = [];
  const out: Record<string, unknown> = { month, day, expiry, spot: S, credit: Math.round(credit * 10) / 10, width, rr };
  for (const mode of ["LEG", "NET"] as const) {
    const r = await walkIC(legs, days, day, { mode, stopMult: 2.25, targetFrac: 0.65, exitDay, slip: SLIP }, LOT, intraday);
    out[mode] = r;
    rows.push({ ...base, test: `pop_IC_${mode}`, expiry, status: r.reason, exit_day: r.exitDay, legs: legs.map((l) => ({ ...l, delta: [...cands.CE, ...cands.PE].find((c) => c.key === l.key)?.delta })),
      entry_value: credit, exit_value: r.exitValue, pnl_rs: r.pnl,
      extra: { spot_in: S, width, rr, rr_ok: rr <= 1.8, max_profit_rs: Math.round(credit * LOT), max_loss_rs: Math.round((width - credit) * LOT), charges: r.charges, planned_exit: exitDay } });
  }
  await save(rows);
  return out;
}

const rt = (inP: number, outP: number) => Math.round((outP - inP) * LOT - legCharges(inP * LOT, "BUY").total - legCharges(outP * LOT, "SELL").total);
async function saveRows(db: ReturnType<typeof admin>, like: string, from: string, to: string, rows: Record<string, unknown>[]) {
  const del = await db.from("option_bt").delete().like("test", like).gte("date", from).lte("date", to); if (del.error) throw new Error(del.error.message);
  for (let i = 0; i < rows.length; i += 500) { const ins = await db.from("option_bt").insert(rows.slice(i, i + 500)); if (ins.error) throw new Error(ins.error.message); }
}

/** owner 26 Dec 2026, idea 2: first-15-min move > 0.75 SD (60 sessions) → buy that side at 14:45, sell at 15:15. ATM and 2 ITM. */
async function lateDay(db: ReturnType<typeof admin>, from: string, to: string, indexOnly: boolean) {
  const t = await researchToken(db); if (!t) return { error: "no token" };
  const up = new Up(t), by = new Map<string, Map<number, Candle>>();
  for (const k of await up.nifty1m(addDays(from, -110), to)) { const m = minute(k.t), d = k.t.slice(0, 10); if (m < 0 || m > 374 || wd(d) > 4) continue; if (!by.has(d)) by.set(d, new Map()); by.get(d)!.set(m, k); }
  const days = [...by.keys()].sort().filter((d) => by.get(d)!.size > 300), moves: number[] = [], rows: Record<string, unknown>[] = [], ix: { d: string; side: string; pts: number }[] = [];
  const ex = indexOnly ? [] : await up.expiries();
  for (const d of days) {
    const b = by.get(d)!, o = b.get(0)?.o, c = b.get(14)?.c; if (o == null || c == null) continue;
    const mv = c / o - 1, side = lateSide(moves, mv); moves.push(mv);
    const s0 = b.get(330)?.o, s1 = b.get(360)?.o;
    if (d < from || !side || s0 == null || s1 == null) continue;
    const pts = Math.round(((side === "CE" ? 1 : -1) * (s1 - s0)) * 100) / 100; ix.push({ d, side, pts });
    if (indexOnly) continue;
    const expiry = pickExpiry(d, ex, (x) => days.filter((y) => y < x).pop() ?? "");
    for (const itm of [0, 2]) {
      const base = { test: `pop_LATE_I${itm}`, date: d, side, expiry, entry_time: "14:45", exit_time: "15:15", exit_day: d, extra: { itm, nifty_pts: pts, spot_in: s0 } };
      const strike = atmStrike(s0) - (side === "CE" ? 50 : -50) * itm, key = expiry ? await up.key(expiry, strike, side) : null;
      const oc = key ? await up.opt(key, d) : [], i = openAt(oc, d, "14:45"), x = openAt(oc, d, "15:15");
      if (i == null || x == null) { rows.push({ ...base, status: "SKIPPED", reason: "no option price" }); continue; }
      rows.push({ ...base, status: "TIME", legs: { strike, key }, entry_value: i + SLIP, exit_value: x - SLIP, pnl_rs: rt(i + SLIP, x - SLIP) });
    }
  }
  if (!indexOnly) await saveRows(db, "pop\\_LATE\\_%", from, to, rows);
  return { from, to, days: days.filter((d) => d >= from).length, ix };
}

/** owner 26 Dec 2026, idea 3: Nifty above its 200-day average and RSI(2) < 10 → monthly CE 100 pts ITM; sell when Nifty is above
 *  its 5-day average or after 5 sessions. C = decided at 15:20, traded 15:21 · CS = C + 25% premium stop · N = decided on the close,
 *  traded next session 09:20. One position at a time. index → Nifty points only, from daily candles (close-to-close / next open). */
async function dip(db: ReturnType<typeof admin>, from: string, to: string, indexOnly: boolean) {
  const t = await researchToken(db); if (!t) return { error: "no token" };
  const up = new Up(t);
  const dl: Candle[] = [];
  for (let s = addDays(from, -420); s <= to; s = addDays(s, 1800)) { const e = addDays(s, 1799) < to ? addDays(s, 1799) : to; dl.push(...up.candles((await up.get(`/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/days/1/${e}/${s}`)).data?.candles)); }
  const D = dl.map((k) => ({ d: k.t.slice(0, 10), o: k.o, c: k.c })).filter((k) => wd(k.d) < 5), cl = D.map((k) => k.c);
  if (indexOnly) {
    const out: Record<string, unknown>[] = [];
    for (let i = 200; i < D.length; i++) {
      if (D[i].d < from || !dipBuy(cl.slice(0, i + 1))) continue;
      let j = i + 1; while (j < D.length && !dipExit(cl.slice(0, j + 1), j - i)) j++;
      if (j >= D.length) break;
      out.push({ d: D[i].d, x: D[j].d, held: j - i, pct: Math.round((cl[j] / cl[i] - 1) * 1e4) / 100, n_pct: D[j + 1] ? Math.round((D[j + 1].o / D[i + 1].o - 1) * 1e4) / 100 : null });
      i = j - 1; // the exit day itself may give a new signal only if it is again a dip (it closed above its 5-day average, so no)
    }
    return { from, to, first: D[0]?.d, trades: out };
  }
  const m1 = new Map<string, number>(); // spot at 15:20
  for (const k of await up.nifty1m(from, to)) if (minute(k.t) === 365) m1.set(k.t.slice(0, 10), k.o);
  const all = (await up.expiries()).sort(), rows: Record<string, unknown>[] = [], idx = new Map(D.map((k, i) => [k.d, i]));
  const contract = async (day: string, spot: number, at: string) => {
    const strike = Math.round(spot / 100) * 100 - 100;
    for (const m of [...new Set(all.map((e) => e.slice(0, 7)))].filter((x) => x >= day.slice(0, 7)).slice(0, 3)) {
      for (const e of all.filter((x) => x.startsWith(m) && x >= day).reverse()) {
        const key = await up.key(e, strike, "CE"), px = key ? openAt(await up.opt(key, day), day, at) : null;
        if (px == null) continue;
        if (e < addDays(day, 10)) break;
        return { key: key!, expiry: e, strike, px };
      }
    }
    return null;
  };
  for (const v of ["C", "CS", "N"] as const) {
    for (let i = 200; i < D.length; i++) {
      if (D[i].d < from) continue;
      const near = v !== "N", at = near ? "15:21" : "09:20";
      const ser = (q: number) => (near ? (m1.has(D[q].d) ? [...cl.slice(0, q), m1.get(D[q].d)!] : null) : cl.slice(0, q + 1));
      const s0 = ser(i); if (!s0 || !dipBuy(s0)) continue;
      const e = near ? i : i + 1; if (!D[e]) break;
      const base = { test: `pop_DIP_${v}`, date: D[e].d, side: "CE", entry_time: at, extra: { signal: D[i].d } as Record<string, unknown> };
      let x = -1; for (let j = i + 1; j < D.length; j++) { const s = ser(j); if (s && dipExit(s, j - i)) { x = near ? j : j + 1; break; } }
      if (x < 0 || !D[x]) { rows.push({ ...base, status: "SKIPPED", reason: "still open at the end of the data" }); break; }
      const spot = near ? s0[s0.length - 1] : D[e].o, k = await contract(D[e].d, spot, at);
      i = x - (near ? 0 : 1); // flat again: look for a new dip from the session after the exit decision
      if (!k) { rows.push({ ...base, status: "SKIPPED", reason: "no option price / expiry not in the data" }); continue; }
      const inP = k.px + SLIP, stop = v === "CS" ? inP * 0.75 : null;
      let outP: number | null = null, xd = D[x].d, xt = at, st = "RULE", low = inP;
      for (let q = e; q <= x && outP == null; q++) {
        for (const o of await up.opt(k.key, D[q].d)) {
          const s = candleSlot(o.t); if ((q === e && s <= at) || (q === x && s >= at)) continue;
          low = Math.min(low, o.l);
          if (stop != null && o.l <= stop) { outP = Math.min(o.o, stop) - SLIP; xd = D[q].d; xt = s; st = "STOP"; break; }
        }
      }
      if (outP == null) { const p = openAt(await up.opt(k.key, D[x].d), D[x].d, at); if (p == null) { rows.push({ ...base, status: "SKIPPED", reason: "no exit price" }); continue; } outP = p - SLIP; }
      const sx = near ? m1.get(D[x].d)! : D[x].o;
      rows.push({ ...base, expiry: k.expiry, status: st, exit_day: xd, exit_time: xt, legs: { strike: k.strike, key: k.key }, entry_value: inP, exit_value: outP, pnl_rs: rt(inP, outP),
        extra: { ...base.extra, spot_in: spot, spot_out: sx, nifty_pts: Math.round(sx - spot), held: idx.get(xd)! - e, worst_open_rs: Math.round((low - inP) * LOT) } });
    }
  }
  await saveRows(db, "pop\\_DIP\\_%", from, to, rows);
  return { from, to, n: rows.length, skipped: rows.filter((r) => r.status === "SKIPPED").map((r) => [r.test, r.date, r.reason]) };
}
