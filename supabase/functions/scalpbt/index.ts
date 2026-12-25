// Edge Function `scalpbt` — research only (owner 24 Dec 2026): copies raw 1-minute data for the scalp study into
// scalp_opt / scalp_ix. Nifty weekly options of the CURRENT expiry (expiry day included, no roll), strikes from the day's
// lowest ATM − 3 to highest ATM + 3 (50-point steps), CE and PE, with volume and OI; plus Nifty 50 and India VIX minutes.
// Read-only Upstox GETs (expired-instruments + historical candles). No orders, no alerts, no live effect.
// Auth: scheduler secret. Body: {"from":"2026-10-01","to":"2026-10-09"} (keep it to about a week per call).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { atmStrike } from "../_shared/optbt.ts";
import { researchToken } from "../_shared/research_token.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
/** '2026-12-18T09:15:00+05:30' → minutes since 09:15 IST (Upstox candle times are IST). */
const minute = (t: string) => +t.slice(11, 13) * 60 + +t.slice(14, 16) - 555;
const N50 = "NSE_INDEX|Nifty 50", VIX = "NSE_INDEX|India VIX", STEP = 50, WING = 3;

function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function get(token: string, path: string): Promise<any> {
  for (let a = 0; a < 4; a++) {
    if (a) await new Promise((r) => setTimeout(r, 1500 * a));
    const r = await fetch(`https://api.upstox.com${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } });
    const t = await r.text();
    if (r.status === 429 || r.status >= 500) continue;
    if (r.status !== 200) throw new Error(`HTTP ${r.status} ${path.slice(0, 120)}: ${t.slice(0, 160)}`);
    return JSON.parse(t);
  }
  throw new Error(`Upstox retry limit ${path.slice(0, 120)}`);
}

Deno.serve(async (req) => {
  const db = admin();
  const { data: okSecret } = await db.rpc("srv_check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!okSecret) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  const from = String(body.from), to = String(body.to);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from || addDays(from, 14) < to) {
    return json({ error: "from/to must be dates, at most 14 days apart" }, 400);
  }
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  const tk = token as string;
  try {
    const expiries = ((await get(tk, `/v2/expired-instruments/expiries?instrument_key=${enc(N50)}`)).data ?? [] as string[]).sort();
    const ix = async (key: string) => ((await get(tk, `/v3/historical-candle/${enc(key)}/minutes/1/${to}/${from}`)).data?.candles ?? []) as any[][];
    const [nifty, vix] = [await ix(N50), await ix(VIX)];
    const vixAt = new Map<string, number>(vix.map((x) => [`${x[0].slice(0, 10)}#${minute(x[0])}`, +x[4]]));
    const byDay = new Map<string, any[][]>();
    for (const x of nifty) { const m = minute(x[0]); if (m < 0 || m > 374) continue; const d = x[0].slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(x); }

    const done: Record<string, unknown> = {};
    const contracts = new Map<string, any[]>();
    for (const [day, rows] of [...byDay.entries()].sort()) {
      const expiry = expiries.find((e: string) => e >= day);
      if (!expiry) { done[day] = "no expired contract yet"; continue; }
      const ixRows = rows.map((x) => ({ day, m: minute(x[0]), n_o: +x[1], n_h: +x[2], n_l: +x[3], n_c: +x[4], vix: vixAt.get(`${day}#${minute(x[0])}`) ?? null }));
      let r = await db.from("scalp_ix").upsert(ixRows); if (r.error) throw new Error(r.error.message);

      const atms = rows.flatMap((x) => [atmStrike(+x[2], STEP), atmStrike(+x[3], STEP)]);
      const lo = Math.min(...atms) - WING * STEP, hi = Math.max(...atms) + WING * STEP;
      if (!contracts.has(expiry)) contracts.set(expiry, (await get(tk, `/v2/expired-instruments/option/contract?instrument_key=${enc(N50)}&expiry_date=${expiry}`)).data ?? []);
      const list = contracts.get(expiry)!.filter((c) => +c.strike_price >= lo && +c.strike_price <= hi && (c.instrument_type === "CE" || c.instrument_type === "PE"));
      let n = 0;
      for (const c of list) {
        const raw = ((await get(tk, `/v2/expired-instruments/historical-candle/${enc(c.instrument_key)}/1minute/${day}/${day}`)).data?.candles ?? []) as any[][];
        const out = raw.filter((x) => x[0].slice(0, 10) === day && minute(x[0]) >= 0 && minute(x[0]) <= 374).map((x) => ({
          day, expiry, strike: +c.strike_price, typ: c.instrument_type, m: minute(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4], vol: Math.round(+x[5]), oi: Math.round(+x[6]),
        }));
        for (let i = 0; i < out.length; i += 1000) { r = await db.from("scalp_opt").upsert(out.slice(i, i + 1000)); if (r.error) throw new Error(r.error.message); }
        n += out.length;
      }
      done[day] = { expiry, strikes: `${lo}-${hi}`, contracts: list.length, rows: n };
    }
    await db.from("logs").insert({ job: "scalpbt", level: "info", message: `scalpbt ${from}..${to}: ${Object.keys(done).length} days`, data: done });
    return json({ from, to, done });
  } catch (e) {
    await db.from("logs").insert({ job: "scalpbt", level: "error", message: `scalpbt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});
