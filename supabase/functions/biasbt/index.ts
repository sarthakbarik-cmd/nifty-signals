// Edge Function `biasbt` — research only (owner 9 Dec 2026): is a bias taken after the first 15-min candle (09:30)
// better than the 09:20 bias? Nifty 1-min history (Upstox). No orders, no alerts, no live effect. Auth: scheduler secret.
// Body: {"from":"2025-12-01","to":"2025-12-31"} → rows in option_bt: test = "bias_day" (one per day, every variant)
// and "bias_sig" (every Signal Desk setup inside the live window, with its index result and each variant's verdict).
// Variants: B920 = current rule (09:20 price vs CPR / PDC band) · B930 = same rule on the 09:15 candle's close ·
//   B930G = B930 + candle colour agrees · B930M = B930 + close in the candle's upper half (UP) / lower half (DOWN) ·
//   AGREE = B920 and B930 both set and the same.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import type { Candle } from "../_shared/candles.ts";
import { LIVE, morningBias, scanSignals, trackIndex } from "../_shared/signals.ts";
import { computeLevels, type Levels } from "../_shared/levels.ts";
import { candleDate, candleSlot } from "../_shared/time.ts";
import { researchToken } from "../_shared/research_token.ts";

type B = "UP" | "DOWN" | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const r2 = (x: number) => Math.round(x * 100) / 100;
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

/** The current rule (price vs CPR and the previous-close band) applied to any price. */
export function ruleAt(p: number, lv: Levels, band = 20): B {
  if ((p >= lv.BC && p <= lv.TC) || Math.abs(p - lv.PDC) <= band) return null;
  return p > lv.TC ? "UP" : "DOWN";
}

export function variants(day: Candle[], lv: Levels) {
  const b920 = morningBias(day, lv).bias;
  const first = day.filter((k) => candleSlot(k.t) >= "09:15" && candleSlot(k.t) < "09:30");
  if (first.length < 10) return null;
  const k = { o: first[0].o, h: Math.max(...first.map((x) => x.h)), l: Math.min(...first.map((x) => x.l)), c: first[first.length - 1].c };
  const b930 = ruleAt(k.c, lv);
  const b930g = b930 && ((b930 === "UP") === (k.c > k.o)) && k.c !== k.o ? b930 : null;
  const mid = (k.h + k.l) / 2;
  const b930m = b930 && (b930 === "UP" ? k.c >= mid : k.c <= mid) ? b930 : null;
  const agree = b920 && b920 === b930 ? b920 : null;
  return { k, B920: b920, B930: b930, B930G: b930g, B930M: b930m, AGREE: agree };
}
export const NAMES = ["B920", "B930", "B930G", "B930M", "AGREE"] as const;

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
    const byDay = new Map<string, Candle[]>();
    for (const c of c1) { const d = candleDate(c.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push(c); }
    const days = [...byDay.keys()].sort();
    const testDays = new Set(days.filter((d) => d >= from && d <= to));
    const dayRows: any[] = [], vBy = new Map<string, ReturnType<typeof variants>>();
    for (let i = 1; i < days.length; i++) {
      const d = days[i];
      if (!testDays.has(d)) continue;
      const prev = byDay.get(days[i - 1])!, cur = byDay.get(d)!;
      const lv = computeLevels({ h: Math.max(...prev.map((x) => x.h)), l: Math.min(...prev.map((x) => x.l)), c: prev[prev.length - 1].c }, 20);
      const v = variants(cur, lv);
      vBy.set(d, v);
      if (!v) continue;
      const p920 = morningBias(cur, lv).price;
      const at = (hhmm: string) => cur.filter((x) => candleSlot(x.t) <= hhmm).at(-1)?.c ?? null;
      const c1514 = at("15:14"), close = cur[cur.length - 1].c;
      const after = cur.filter((x) => candleSlot(x.t) >= "09:30" && candleSlot(x.t) < "15:15");
      dayRows.push({ test: "bias_day", date: d, side: v.B930 ?? "NONE", entry_time: "09:30", exit_day: d, exit_time: "15:15", status: "INFO",
        reason: "bias variants", entry_value: v.k.c, exit_value: c1514, pnl_rs: c1514 != null ? r2(c1514 - v.k.c) : 0,
        extra: { lv: { P: lv.P, TC: lv.TC, BC: lv.BC, PDC: lv.PDC, PDH: lv.PDH, PDL: lv.PDL }, p920, k930: v.k, c1514, close,
          hi_after: after.length ? Math.max(...after.map((x) => x.h)) : null, lo_after: after.length ? Math.min(...after.map((x) => x.l)) : null,
          B920: v.B920, B930: v.B930, B930G: v.B930G, B930M: v.B930M, AGREE: v.AGREE } });
    }
    const sigs = scanSignals(c1, testDays).filter((s) => LIVE.setups.includes(s.setup) && s.time >= LIVE.from && s.time <= LIVE.to);
    const sigRows = sigs.map((s) => {
      const r = trackIndex(byDay.get(s.date) ?? [], s), v = vBy.get(s.date);
      const verdict: Record<string, string> = {};
      for (const n of NAMES) { const b = v ? v[n] : null; verdict[n] = b == null ? "NONE" : (b === "UP") === (s.dir === "LONG") ? "WITH" : "AGAINST"; }
      return { test: "bias_sig", date: s.date, side: s.dir, entry_time: s.time, exit_day: s.date, exit_time: r.exit_time, status: r.status,
        reason: s.kind, entry_value: s.close, exit_value: r2(s.close + (s.dir === "LONG" ? 1 : -1) * r.pts), pnl_rs: r.pts,
        extra: { setup: s.setup, kind: s.kind, pts: r.pts, ...verdict } };
    });
    const del = await db.from("option_bt").delete().in("test", ["bias_day", "bias_sig"]).gte("date", from).lte("date", to);
    if (del.error) throw new Error(del.error.message);
    const rows = [...dayRows, ...sigRows];
    for (let i = 0; i < rows.length; i += 500) { const ins = await db.from("option_bt").insert(rows.slice(i, i + 500)); if (ins.error) throw new Error(ins.error.message); }
    await db.from("logs").insert({ job: "biasbt", level: "info", message: `biasbt ${from}..${to}: ${dayRows.length} days, ${sigRows.length} setups` });
    return json({ from, to, days: dayRows.length, setups: sigRows.length });
  } catch (e) {
    await db.from("logs").insert({ job: "biasbt", level: "error", message: `biasbt ${from}..${to} failed: ${(e as Error).message}` });
    return json({ error: (e as Error).message }, 500);
  }
});
