// Edge Function `sigbt` — research only: Signal Desk setups (rules in _shared/signals.ts) on Nifty 1-min history (Upstox).
// Index outcome only (+30 before −20, else 15:15). No orders, no alerts, no live effect. Auth: scheduler secret.
// Body: {"from":"2025-12-01","to":"2025-12-31"} → rows in option_bt (test = sig_ORB / sig_PDHL / sig_CANDLE) + a summary.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { capPerDay, morningBias, scanSignals, trackIndex } from "../_shared/signals.ts";
import { computeLevels } from "../_shared/levels.ts";
import { candleDate } from "../_shared/time.ts";
import { researchToken } from "../_shared/research_token.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };

function admin() {
  let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) key = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
  return createClient(Deno.env.get("SUPABASE_URL")!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function nifty1m(token: string, from: string, to: string): Promise<Candle[]> {
  const out: Candle[] = [];
  for (let s = from; s <= to; s = addDays(s, 28)) {
    const e = addDays(s, 27) < to ? addDays(s, 27) : to;
    let data: any = null;
    for (let a = 0; a < 3 && !data; a++) {
      if (a) await new Promise((r) => setTimeout(r, 1500 * a));
      const r = await fetch(`https://api.upstox.com/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/minutes/1/${e}/${s}`, { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } });
      if (r.status === 200) data = await r.json(); else if (r.status !== 429 && r.status < 500) throw new Error(`Upstox HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
    }
    if (!data) throw new Error("Upstox retry limit");
    out.push(...((data.data?.candles ?? []) as any[][]).map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4] })));
  }
  return out.sort((a, b) => a.t.localeCompare(b.t));
}

Deno.serve(async (req) => {
  const db = admin();
  const { data: okSecret } = await db.rpc("srv_check_cron_secret", { p_secret: req.headers.get("x-cron-secret") ?? "" });
  if (!okSecret) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  const from = String(body.from), to = String(body.to);
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  try {
    const c1 = await nifty1m(token as string, addDays(from, -10), to);
    const testDays = new Set(c1.map((c) => candleDate(c.t)).filter((d) => d >= from && d <= to));
    const byDay = new Map<string, Candle[]>();
    for (const c of c1) { const d = candleDate(c.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(c); }
    const sigs = scanSignals(c1, testDays);
    // 09:20 morning bias per day (levels from the previous session in the data)
    const days = [...byDay.keys()].sort(), mb = new Map<string, "UP" | "DOWN" | null>();
    for (let i = 1; i < days.length; i++) {
      const prev = byDay.get(days[i - 1])!;
      const lv = computeLevels({ h: Math.max(...prev.map((x) => x.h)), l: Math.min(...prev.map((x) => x.l)), c: prev[prev.length - 1].c }, 20);
      mb.set(days[i], morningBias(byDay.get(days[i])!, lv).bias);
    }
    const sent = new Set(capPerDay(sigs).map((s) => `${s.date}${s.time}${s.setup}${s.dir}`));
    const rows = sigs.map((s) => {
      const r = trackIndex(byDay.get(s.date) ?? [], s);
      return { test: `sig_${s.setup}`, date: s.date, side: s.dir, entry_time: s.time, exit_day: s.date, exit_time: r.exit_time, status: r.status,
        reason: s.kind, entry_value: s.close, exit_value: Math.round((s.close + (s.dir === "LONG" ? 1 : -1) * r.pts) * 100) / 100, pnl_rs: r.pts,
        extra: { kind: s.kind, level: s.level, level_price: s.level_price, invalid: s.invalid, pts: r.pts,
          morning: mb.get(s.date) == null ? "NONE" : (mb.get(s.date) === "UP") === (s.dir === "LONG") ? "WITH" : "AGAINST", within_cap: sent.has(`${s.date}${s.time}${s.setup}${s.dir}`) } };
    });
    const del = await db.from("option_bt").delete().like("test", "sig_%").gte("date", from).lte("date", to);
    if (del.error) throw new Error(del.error.message);
    for (let i = 0; i < rows.length; i += 500) { const ins = await db.from("option_bt").insert(rows.slice(i, i + 500)); if (ins.error) throw new Error(ins.error.message); }
    const summary: Record<string, { n: number; hit: number; miss: number; time: number; pts: number }> = {};
    for (const r of rows) {
      const s = (summary[r.test] ??= { n: 0, hit: 0, miss: 0, time: 0, pts: 0 });
      s.n++; s.pts += r.pnl_rs; if (r.status === "HIT") s.hit++; else if (r.status === "MISS") s.miss++; else s.time++;
    }
    await db.from("logs").insert({ job: "sigbt", level: "info", message: `sigbt ${from}..${to}: ${rows.length} signals on ${testDays.size} days`, data: summary });
    return json({ from, to, days: testDays.size, signals: rows.length, summary });
  } catch (e) {
    await db.from("logs").insert({ job: "sigbt", level: "error", message: `sigbt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});
