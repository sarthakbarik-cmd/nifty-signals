// Edge Function `btstbt` — research only: BTST far-OTM long strangle, priced with REAL expired-option candles (Upstox Plus).
// No orders, no alerts, no live effect. Auth: scheduler secret. Body: {"from":"2025-12-01","to":"2025-12-31"} → option_bt (test = btst).
// Rules (fixed before testing, from the owner's Tradl screenshot, 30 Nov 2026):
//  • Every trading day at 15:28 buy 1 lot CE + 1 lot PE of the first weekly expiry AFTER today, each the strike whose 15:28 premium
//    is closest to ₹5. No stop, no target. Sell both at 09:16 the next trading day.
//  • Fills: open of the decision minute (or the last traded price before it). Costs: ₹100 per day + 0.1 pt slippage per leg per side.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { researchToken } from "../_shared/research_token.ts";

interface Candle { t: string; o: number; h: number; l: number; c: number }
const LOT = 65, COST = 100, SLIP = 0.1, TARGET = 5, STEP = 50;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const ist = (ts: string) => { const t = new Date(Date.parse(ts) + 330 * 60_000); return { d: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`, m: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}` }; };

/** Price at a decision minute: open of that minute's candle, else the last close before it (same day only). */
function priceAt(c: Candle[], day: string, hhmm: string): number | null {
  let prev: number | null = null;
  for (const k of c) {
    const { d, m } = ist(k.t);
    if (d !== day) continue;
    if (m === hhmm) return k.o;
    if (m > hhmm) return prev ?? k.o;
    prev = k.c;
  }
  return prev;
}

function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}

class Up {
  calls = 0;
  failed = 0;
  constructor(private token: string) {}
  async get(path: string): Promise<any> {
    let errs = 0;
    for (let a = 0; a < 5; a++) {
      // pace requests; back off on 429 (rate limit), but give up after one retry on a server error
      await new Promise((r) => setTimeout(r, a ? 1500 * a : 120));
      this.calls++;
      const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${this.token}` } });
      const t = await r.text();
      if (r.status === 429) continue;
      if (r.status >= 500) { if (++errs >= 2) break; continue; }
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
  async opt(key: string, from: string, to: string): Promise<Candle[]> {
    const k = `${key}@${from}@${to}`;
    if (!this.oc.has(k)) {
      // a contract/day Upstox keeps failing on counts as "no price" (that strike is skipped) instead of aborting the month
      let c: Candle[] = [];
      try { c = this.candles((await this.get(`/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${to}/${from}`)).data?.candles); }
      catch { this.failed++; }
      this.oc.set(k, c);
    }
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
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  const up = new Up(token as string);
  try {
    const expiries = (await up.expiries()).sort();
    const n1 = await up.nifty1m(from, addDays(to, 7));
    const days = [...new Set(n1.map((c) => ist(c.t).d))].sort();
    const rows: Record<string, unknown>[] = [];
    const started = Date.now();
    let doneThrough = "";
    for (let i = 0; i < days.length - 1; i++) {
      const d = days[i], nd = days[i + 1];
      if (d < from || d > to) continue;
      if (Date.now() - started > 120_000) break; // time guard: save what is done, the caller re-runs the rest
      doneThrough = d;
      const base = { test: "btst", date: d, side: "STRANGLE", entry_time: "15:28", exit_day: nd, exit_time: "09:16" };
      const exp = expiries.find((e) => e > d);
      if (!exp) { rows.push({ ...base, status: "SKIPPED", reason: "no expired-contract data" }); continue; }
      const spot = priceAt(n1, d, "15:28");
      if (spot == null) { rows.push({ ...base, expiry: exp, status: "SKIPPED", reason: "no Nifty price at 15:28" }); continue; }
      const legs: Record<string, unknown> = {};
      let ok = true, pnl = -COST;
      for (const type of ["CE", "PE"] as const) {
        // start 300 pts OTM; walk outward while the premium is above ₹5 (inward while below) until it crosses ₹5,
        // then pick the strike whose premium is closest to ₹5
        const out = type === "CE" ? 1 : -1, atm = (type === "CE" ? Math.ceil(spot / STEP) : Math.floor(spot / STEP)) * STEP;
        let k = atm + out * 300, dir = 0;
        const seen: { strike: number; key: string; p: number; c: Candle[] }[] = [];
        for (let step = 0; step < 16; step++) {
          if (out * (k - atm) <= 0) break; // never cross to ATM/ITM
          const key = await up.key(exp, k, type);
          const c = key ? await up.opt(key, d, nd) : [], p = key ? priceAt(c, d, "15:28") : null;
          if (p != null) {
            seen.push({ strike: k, key: key!, p, c });
            const want = p > TARGET ? out : -out; // above ₹5 → further OTM; below → closer
            if (dir === 0) dir = want; else if (want !== dir) break; // crossed ₹5
          }
          k += (dir || out) * STEP;
        }
        if (!seen.length) { ok = false; break; }
        const pick = seen.reduce((a, b) => (Math.abs(b.p - TARGET) < Math.abs(a.p - TARGET) ? b : a));
        const exit = priceAt(pick.c, nd, "09:16");
        if (exit == null) { ok = false; break; }
        pnl += ((exit - SLIP) - (pick.p + SLIP)) * LOT;
        legs[type] = { strike: pick.strike, key: pick.key, in: pick.p, out: exit };
      }
      if (!ok) { rows.push({ ...base, expiry: exp, status: "SKIPPED", reason: "no usable far-OTM price" }); continue; }
      const L = legs as any;
      rows.push({ ...base, expiry: exp, status: "CLOSED", legs, entry_value: Math.round((L.CE.in + L.PE.in) * 100) / 100,
        exit_value: Math.round((L.CE.out + L.PE.out) * 100) / 100, pnl_rs: Math.round(pnl),
        extra: { spot, next_open: priceAt(n1, nd, "09:16"), gap_pts: Math.round(((priceAt(n1, nd, "09:16") ?? spot) - spot) * 100) / 100 } });
    }
    const del = await db.from("option_bt").delete().eq("test", "btst").gte("date", from).lte("date", doneThrough || from);
    if (del.error) throw new Error(del.error.message);
    if (rows.length) { const ins = await db.from("option_bt").insert(rows); if (ins.error) throw new Error(ins.error.message); }
    const done = rows.filter((r) => r.status === "CLOSED");
    const summary = { days: done.length, skipped: rows.length - done.length, wins: done.filter((r) => (r.pnl_rs as number) > 0).length,
      pnl: done.reduce((a, r) => a + (r.pnl_rs as number), 0), api_calls: up.calls, failed_fetches: up.failed, done_through: doneThrough };
    await db.from("logs").insert({ job: "btstbt", level: "info", message: `btstbt ${from}..${to}`, data: summary });
    return json({ from, to, done_through: doneThrough, summary });
  } catch (e) {
    await db.from("logs").insert({ job: "btstbt", level: "error", message: `btstbt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});

// Result (real expired-option prices, Dec 2025 – Jul 2026, 165 nights, 1 lot CE + 1 lot PE at ~₹5, ₹100 + slippage per night).
// Stopped there at the owner's request (Aug–Nov not run):
//   Total −₹21,718 · 22 / 165 winning nights (13%) · avg win +₹1,824 · avg loss −₹433 · max drawdown −₹31,250.
//   By month: Dec −4,724 · Jan −3,995 · Feb +11,035 · Mar −354 · Apr −7,813 · May −5,991 · Jun −4,904 · Jul −4,972.
//   Best night 2 Feb 2026 +₹18,142 (690-pt gap up); without it −₹39,860. Only big overnight gaps (≈ 430+ pts) paid. Not adopted.
