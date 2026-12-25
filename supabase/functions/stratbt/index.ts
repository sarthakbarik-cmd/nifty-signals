// Edge Function `stratbt` — research only: "trend-aligned bracket" ATM option buying (rules in _shared/s2.ts), priced with REAL
// expired-option candles (Upstox Plus). No orders, no alerts, no live effect. Auth: scheduler secret.
// Body: {"from":"2025-12-01","to":"2025-12-31"}  → rows in option_bt (test = s2_E1_B1 … s2_E3_B3) + a summary.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { openAt } from "../_shared/emax.ts";
import { BRACKETS, bracketExit, ENTRIES, signals } from "../_shared/s2.ts";
import { atmStrike, closeAt, LOT, pickExpiry } from "../_shared/optbt.ts";
import { researchToken } from "../_shared/research_token.ts";

const COST = 125, SLIP = 1; // ₹ charges per round trip + 1 point slippage
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const wd = (d: string) => (new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay() + 6) % 7;

function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}

class Up {
  constructor(private token: string) {}
  async get(path: string): Promise<any> {
    for (let a = 0; a < 3; a++) {
      if (a) await new Promise((r) => setTimeout(r, 1200 * a));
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
  /** Nifty 1-min candles, fetched in ≤ 28-day chunks. */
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
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  const up = new Up(token as string);
  try {
    const { data: hol } = await db.from("app_config").select("value").eq("key", "holidays").maybeSingle();
    const holidays = new Set<string>((hol?.value?.dates ?? []) as string[]);
    const expiries = (await up.expiries()).sort();
    const isTrading = (d: string) => (wd(d) < 5 && !holidays.has(d)) || expiries.includes(d);
    const prevTrading = (d: string) => { let p = addDays(d, -1); while (!isTrading(p)) p = addDays(p, -1); return p; };
    const c1 = await up.nifty1m(addDays(from, -14), to);
    const testDays = new Set(c1.map((c) => c.t.slice(0, 10)).filter((d) => d >= from && d <= to));
    const sig = signals(c1, testDays);
    // price every signal once (entry + the option's candles); brackets/limits are applied per test below
    const priced = new Map<number, { key: string; strike: number; expiry: string; entry: number; candles: Candle[] } | string>();
    for (let n = 0; n < sig.length; n++) {
      const s = sig[n], exp = pickExpiry(s.date, expiries, prevTrading);
      if (!exp) { priced.set(n, "no expired-contract data"); continue; }
      const strike = atmStrike(s.spot), key = await up.key(exp, strike, s.side);
      if (!key) { priced.set(n, `strike ${strike} not listed`); continue; }
      const c = await up.opt(key, s.date), entry = openAt(c, s.date, s.min);
      priced.set(n, entry == null ? "no option price" : { key, strike, expiry: exp, entry, candles: c });
    }
    const rows: Record<string, unknown>[] = [];
    for (const E of ENTRIES) for (const B of BRACKETS) {
      const test = `s2_${E}_${B.name}`;
      let day = "", busyUntil = "", count = 0, dayPnl = 0;
      for (let n = 0; n < sig.length; n++) {
        const s = sig[n];
        if (s.entry !== E) continue;
        if (s.date !== day) { day = s.date; busyUntil = ""; count = 0; dayPnl = 0; }
        if ((busyUntil && s.min <= busyUntil) || count >= 2 || dayPnl <= -3000) continue;
        const p = priced.get(n)!;
        const base = { test, date: s.date, side: s.side, entry_time: s.min, exit_day: s.date, extra: { spot: s.spot } as Record<string, unknown> };
        if (typeof p === "string") { rows.push({ ...base, status: "SKIPPED", reason: p }); continue; }
        const f = bracketExit(p.candles, s.date, s.min, p.entry, B);
        if (!f) { rows.push({ ...base, status: "SKIPPED", reason: "no option prices after entry" }); continue; }
        const pnl = Math.round((f.exit - p.entry - SLIP) * LOT - COST);
        count++; dayPnl += pnl; busyUntil = f.exitMin;
        rows.push({ ...base, expiry: p.expiry, status: f.reason, exit_time: f.exitMin, legs: { buy: { strike: p.strike, key: p.key } },
          entry_value: p.entry, exit_value: f.exit, pnl_rs: pnl });
      }
    }
    const del = await db.from("option_bt").delete().like("test", "s2_%").gte("date", from).lte("date", to);
    if (del.error) throw new Error(del.error.message);
    for (let i = 0; i < rows.length; i += 500) { const ins = await db.from("option_bt").insert(rows.slice(i, i + 500)); if (ins.error) throw new Error(ins.error.message); }
    const summary: Record<string, { trades: number; wins: number; pnl: number; skipped: number }> = {};
    for (const r of rows) {
      const s = (summary[r.test as string] ??= { trades: 0, wins: 0, pnl: 0, skipped: 0 });
      if (r.status === "SKIPPED") { s.skipped++; continue; }
      s.trades++; s.pnl += r.pnl_rs as number; if ((r.pnl_rs as number) > 0) s.wins++;
    }
    await db.from("logs").insert({ job: "stratbt", level: "info", message: `stratbt ${from}..${to}: ${rows.length} rows, ${sig.length} signals`, data: summary });
    return json({ from, to, days: testDays.size, signals: sig.length, summary });
  } catch (e) {
    await db.from("logs").insert({ job: "stratbt", level: "error", message: `stratbt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});
