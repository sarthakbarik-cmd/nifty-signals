// Edge Function `emabt` — research only: EMA-crossover ATM option buying, priced with REAL expired-option candles
// (Upstox Plus expired instruments). No orders, no alerts, no live effect. Auth: scheduler secret.
// Body: {"from":"2025-12-01","to":"2025-12-31"}  → rows in option_bt (test = ema_X1 … ema_X4) + a summary.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { EMA_VARIANTS, emaTrades, openAt } from "../_shared/emax.ts";
import { atmStrike, closeAt, LOT, pickExpiry } from "../_shared/optbt.ts";
import { researchToken } from "../_shared/research_token.ts";

const COST = 125; // ₹ per round trip (charges + slippage), same as the earlier naked-option test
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
    const rows: Record<string, unknown>[] = [];
    const only = Array.isArray(body.only) ? (body.only as string[]) : null;
    const variants = EMA_VARIANTS.filter((v) => !only || only.includes(v.name));
    for (const v of variants) {
      for (const t of emaTrades(c1, testDays, v)) {
        const pts = Math.round((t.side === "CE" ? 1 : -1) * (t.exit_spot - t.entry_spot) * 100) / 100;
        const base = { test: `ema_${v.name}`, date: t.date, side: t.side, entry_time: t.entry_min, exit_day: t.date, exit_time: t.exit_min,
          extra: { entry_spot: t.entry_spot, exit_spot: t.exit_spot, index_pts: pts, exit: t.reason } as Record<string, unknown> };
        const exp = pickExpiry(t.date, expiries, prevTrading);
        if (!exp) { rows.push({ ...base, status: "SKIPPED", reason: "no expired-contract data" }); continue; }
        // buying: option of the signal side; selling: the opposite option (bullish → sell PE), optional protective leg
        const type: "CE" | "PE" = v.sell ? (t.side === "CE" ? "PE" : "CE") : t.side;
        const strike = atmStrike(t.entry_spot), key = await up.key(exp, strike, type);
        if (!key) { rows.push({ ...base, expiry: exp, status: "SKIPPED", reason: `strike ${strike} not listed` }); continue; }
        const px = async (k: string) => {
          const c = await up.opt(k, t.date);
          return { pin: openAt(c, t.date, t.entry_min), pout: t.reason === "TIME" ? closeAt(c, t.date, "15:14") : openAt(c, t.date, t.exit_min) };
        };
        const main = await px(key);
        if (main.pin == null || main.pout == null) { rows.push({ ...base, expiry: exp, status: "SKIPPED", reason: "no option prices" }); continue; }
        let pnl = v.sell ? (main.pin - main.pout) * LOT - COST : (main.pout - main.pin) * LOT - COST;
        const legs: Record<string, unknown> = { [v.sell ? "sell" : "buy"]: { strike, type, key, in: main.pin, out: main.pout } };
        if (v.hedge) {
          const hs = type === "PE" ? strike - v.hedge : strike + v.hedge, hk = await up.key(exp, hs, type);
          const h = hk ? await px(hk) : null;
          if (!hk || h?.pin == null || h?.pout == null) { rows.push({ ...base, expiry: exp, status: "SKIPPED", reason: "no hedge price" }); continue; }
          pnl += (h.pout - h.pin) * LOT - COST;
          legs.buy = { strike: hs, type, key: hk, in: h.pin, out: h.pout };
        }
        rows.push({ ...base, expiry: exp, status: t.reason === "TIME" ? "TIME_EXIT" : "CROSS_EXIT", legs,
          entry_value: main.pin, exit_value: main.pout, pnl_rs: Math.round(pnl) });
      }
    }
    const tests = variants.map((v) => `ema_${v.name}`);
    const del = await db.from("option_bt").delete().in("test", tests).gte("date", from).lte("date", to);
    if (del.error) throw new Error(del.error.message);
    for (let i = 0; i < rows.length; i += 500) { const ins = await db.from("option_bt").insert(rows.slice(i, i + 500)); if (ins.error) throw new Error(ins.error.message); }
    const summary: Record<string, { trades: number; wins: number; pnl: number; pts: number; skipped: number }> = {};
    for (const r of rows) {
      const s = (summary[r.test as string] ??= { trades: 0, wins: 0, pnl: 0, pts: 0, skipped: 0 });
      if (r.status === "SKIPPED") { s.skipped++; continue; }
      s.trades++; s.pnl += r.pnl_rs as number; s.pts += (r.extra as any).index_pts; if ((r.pnl_rs as number) > 0) s.wins++;
    }
    await db.from("logs").insert({ job: "emabt", level: "info", message: `emabt ${from}..${to}: ${rows.length} rows`, data: summary });
    return json({ from, to, days: testDays.size, summary });
  } catch (e) {
    await db.from("logs").insert({ job: "emabt", level: "error", message: `emabt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});
