// Research (owner, 2 Dec 2026): do intraday 15-min support/resistance zones work on Nifty? Read-only; no orders, no Telegram.
// POST {from, to} with the scheduler secret → per test: bounce ≥15 pts before a 15-min close 10 pts through, vs a baseline of plain
// earlier prices tested the same way. Uses docs/zones.js (copied to _shared/zones.js).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
// @ts-ignore plain JS module
import { testDay, testLevel, ZONE_DEFAULTS } from "../_shared/zones.js";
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
type Bar = { t: string; o: number; h: number; l: number; c: number };
async function nifty15(token: string, from: string, to: string): Promise<Bar[]> {
  const out: Bar[] = [];
  for (let s = from; s <= to; s = addDays(s, 28)) {
    const e = addDays(s, 27) < to ? addDays(s, 27) : to;
    let data: any = null;
    for (let a = 0; a < 3 && !data; a++) {
      if (a) await new Promise((r) => setTimeout(r, 1500 * a));
      const r = await fetch(`https://api.upstox.com/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/minutes/15/${e}/${s}`, { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } });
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
  const from = String(body.from), to = String(body.to), tol = Number(body.tol ?? 10), minTouches = Number(body.min ?? 2);
  const o = { ...ZONE_DEFAULTS, tol, minTouches }, bounce = Number(body.bounce ?? 15), brk = Number(body.brk ?? 10);
  const token = await researchToken(db);
  if (!token) return json({ error: "no Upstox token (neither Analytics nor daily login)" }, 412);
  try {
    const bars = await nifty15(token as string, from, to);
    const byDay = new Map<string, Bar[]>();
    for (const b of bars) { const d = b.t.slice(0, 10); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(b); }
    const zone = { n: 0, bounce: 0, brk: 0, none: 0, byTouch: {} as Record<string, { n: number; bounce: number }>, byHalf: {} as Record<string, { n: number; bounce: number }> };
    const base = { n: 0, bounce: 0, brk: 0, none: 0 };
    const days = [...byDay.keys()].sort(), mid = days[Math.floor(days.length / 2)];
    for (const d of days) {
      const day = byDay.get(d)!;
      if (day.length < 20) continue;
      for (const r of testDay(day, o, bounce, brk)) {
        zone.n++; if (r.result === "BOUNCE") zone.bounce++; else if (r.result === "BREAK") zone.brk++; else zone.none++;
        const tk = r.touches >= 3 ? "3+" : "2"; zone.byTouch[tk] ??= { n: 0, bounce: 0 }; zone.byTouch[tk].n++; if (r.result === "BOUNCE") zone.byTouch[tk].bounce++;
        const h = d < mid ? "H1" : "H2"; zone.byHalf[h] ??= { n: 0, bounce: 0 }; zone.byHalf[h].n++; if (r.result === "BOUNCE") zone.byHalf[h].bounce++;
      }
      // baseline: every earlier close (from the 3rd candle) as a level; first return to it from > tol away, tested the same way
      for (let k = 2; k < day.length - 3; k++) {
        const lvl = day[k].c;
        for (let t = k + 2; t < day.length - 1; t++) {
          const prev = day[t].c, next = day[t + 1];
          const side = prev > lvl + tol ? "S" : prev < lvl - tol ? "R" : null;
          if (!side) continue;
          if (side === "S" ? next.l <= lvl + tol : next.h >= lvl - tol) {
            const res = testLevel(day, t + 1, lvl, side, bounce, brk); base.n++;
            if (res === "BOUNCE") base.bounce++; else if (res === "BREAK") base.brk++; else base.none++;
            break;
          }
        }
      }
    }
    const pct = (a: number, n: number) => (n ? Math.round((a / n) * 1000) / 10 : null);
    return json({ from, to, days: days.length, tol, minTouches, bounce, brk, zone: { ...zone, bounce_pct: pct(zone.bounce, zone.n), break_pct: pct(zone.brk, zone.n) },
      baseline: { ...base, bounce_pct: pct(base.bounce, base.n), break_pct: pct(base.brk, base.n) } });
  } catch (e) { return json({ error: (e as Error).message }, 500); }
});
