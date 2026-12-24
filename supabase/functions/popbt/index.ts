// Edge Function `popbt` — research only (owner 24 Dec 2026): popular intraday strategies (ORB, previous-day high/low,
// pivot levels, VWAP pullback, Supertrend) with their OWN stops and targets — rules in _shared/popbt.ts. Signals on
// Nifty 50, trades priced with REAL expired ATM option candles (Upstox, read-only GETs). No orders, no alerts.
// Auth: scheduler secret. Body: {"from":"2026-01-01","to":"2026-01-31"} → rows in option_bt (test = pop_<STRAT>).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { openAt } from "../_shared/emax.ts";
import { atmStrike, LOT, pickExpiry } from "../_shared/optbt.ts";
import { type Bar, bars5, type Day, dayPlans, entryMinute, exitMinute, hhmm, STRATS, supertrend } from "../_shared/popbt.ts";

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
    for (let a = 0; a < 4; a++) {
      if (a) await new Promise((r) => setTimeout(r, 1500 * a));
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
    if (!this.oc.has(k)) this.oc.set(k, this.candles((await this.get(`/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${day}/${day}`)).data?.candles));
    return this.oc.get(k)!;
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

Deno.serve(async (req) => {
  const db = admin();
  const { data: okSecret } = await db.rpc("srv_check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!okSecret) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  const from = String(body.from), to = String(body.to);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from || addDays(from, 40) < to) {
    return json({ error: "from/to must be dates, at most 40 days apart" }, 400);
  }
  const { data: token } = await db.rpc("srv_get_token");
  if (!token) return json({ error: "no Upstox token" }, 412);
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
    const st = { bars: stBars, dir: supertrend(stBars) };

    const rows: Record<string, unknown>[] = [];
    for (let n = 1; n < days.length; n++) {
      const day = days[n];
      if (day.date < from || day.date > to) continue;
      const ctx = { prev: days[n - 1], day, b5: bars5(day), st };
      const expiry = pickExpiry(day.date, expiries, prevTrading);
      for (const strat of STRATS) {
        for (const { plan, exit } of dayPlans(strat, ctx)) {
          const base = { test: `pop_${strat}`, date: day.date, side: plan.side, entry_time: hhmm(entryMinute(plan)), exit_day: day.date,
            extra: { spot_in: plan.spot, spot_out: exit.spot, stop: plan.stop, target: plan.target, nifty_pts: Math.round((plan.side === "CE" ? 1 : -1) * (exit.spot - plan.spot) * 100) / 100 } };
          if (!expiry) { rows.push({ ...base, status: "SKIPPED", reason: "no expired-contract data" }); continue; }
          const strike = atmStrike(plan.spot), key = await up.key(expiry, strike, plan.side);
          if (!key) { rows.push({ ...base, status: "SKIPPED", reason: `strike ${strike} not listed` }); continue; }
          const oc = await up.opt(key, day.date);
          const ein = openAt(oc, day.date, hhmm(entryMinute(plan))), eout = openAt(oc, day.date, hhmm(exitMinute(exit)));
          if (ein == null || eout == null) { rows.push({ ...base, status: "SKIPPED", reason: "no option price" }); continue; }
          const entry = ein + SLIP, exitPx = Math.max(eout - SLIP, 0);
          rows.push({ ...base, expiry, status: exit.reason, exit_time: hhmm(exitMinute(exit)), legs: { buy: { strike, key } },
            entry_value: entry, exit_value: exitPx, pnl_rs: Math.round((exitPx - entry) * LOT - COST) });
        }
      }
    }
    const del = await db.from("option_bt").delete().like("test", "pop_%").gte("date", from).lte("date", to);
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
