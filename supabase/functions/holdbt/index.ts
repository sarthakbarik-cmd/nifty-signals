// Edge Function `holdbt` — research only (owner 10 Dec 2026): buy the ATM option in the 09:20 bias direction and hold
// to 15:15 with a % stop (Plan A), or 2 lots with a partial booking and a step trail (Plan B / T). REAL expired-option
// 1-min candles (Upstox Plus). No orders, no alerts, no live effect. Auth: scheduler secret. Rules: _shared/holdbt.ts.
// Time-of-day test (owner 10 Dec): small ₹ targets, ₹ stops or none, entries at 09:15 / 09:30 / 10:00 / 14:30.
//   {"action":"collect_tod","from","to"} → option_bt test = "tod_day" (one row per day per slot, ATM at that minute)
//   {"action":"sim_tod","targets":[10,15,20],"stops":[0,5,8,10,15,20,30]} (0 = no stop)
// Body: {"action":"collect","from":"2025-12-01","to":"2025-12-31"} → option_bt rows test = "hold_day" (needs bias_day rows)
//       {"action":"sim","variants":[{"plan":"A","sl":0.2}, …]} (default grid if omitted) → summary per variant
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import type { Candle } from "../_shared/candles.ts";
import { atmStrike, pickExpiry } from "../_shared/optbt.ts";
import { type Bar, type HoldCfg, type HoldResult, simulateHold, summarise } from "../_shared/holdbt.ts";
import { candleSlot } from "../_shared/time.ts";
import { SupabaseStore } from "../_shared/store.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const enc = (s: string) => encodeURIComponent(s);
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10) + n)); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; };
const wd = (d: string) => (new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay() + 6) % 7;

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
  async expiries(): Promise<string[]> { return (await this.get(`/v2/expired-instruments/expiries?instrument_key=${enc("NSE_INDEX|Nifty 50")}`)).data ?? []; }
  private cc = new Map<string, any[]>();
  async key(expiry: string, strike: number, type: "CE" | "PE"): Promise<string | null> {
    if (!this.cc.has(expiry)) this.cc.set(expiry, (await this.get(`/v2/expired-instruments/option/contract?instrument_key=${enc("NSE_INDEX|Nifty 50")}&expiry_date=${expiry}`)).data ?? []);
    return this.cc.get(expiry)!.find((x) => Number(x.strike_price) === strike && x.instrument_type === type)?.instrument_key ?? null;
  }
  async optCandles(key: string, day: string): Promise<Candle[]> {
    const raw = (await this.get(`/v2/expired-instruments/historical-candle/${enc(key)}/1minute/${day}/${day}`)).data?.candles ?? [];
    return (raw as any[][]).map((x) => ({ t: String(x[0]), o: +x[1], h: +x[2], l: +x[3], c: +x[4] })).sort((a, b) => a.t.localeCompare(b.t));
  }
}

export const GRID: HoldCfg[] = [
  ...[0.15, 0.2, 0.25, 0.3, 0.4].map((sl) => ({ plan: "A" as const, sl })),
  ...[0.15, 0.2, 0.25].flatMap((sl) => [0.15, 0.2, 0.3].map((tgt) => ({ plan: "B" as const, sl, tgt }))),
  ...[0.2, 0.25].flatMap((sl) => [0.2, 0.3].map((tgt) => ({ plan: "T" as const, sl, tgt }))),
];
const nameOf = (c: HoldCfg) => c.plan === "X" ? `X target +₹${c.pts} no stop` : `${c.plan} SL${Math.round(c.sl * 100)}%${c.tgt ? ` T+${Math.round(c.tgt * 100)}%` : ""}`;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
/** Plan X extras: when targets come, how deep winners dipped first, and how big the no-target days' losses were. */
function xStats(res: { r: HoldResult }[]) {
  const hit = res.filter((x) => x.r.legs[0].why === "TARGET"), miss = res.filter((x) => x.r.legs[0].why !== "TARGET");
  const at = (t: string) => hit.filter((x) => x.r.legs[0].at < t).length;
  const dipped = Object.fromEntries([20, 30, 40, 50, 75, 100].map((p) => [`dip_${p}`, hit.filter((x) => x.r.mae >= p).length]));
  const missDipped = Object.fromEntries([20, 30, 40, 50, 75, 100].map((p) => [`dip_${p}`, miss.filter((x) => x.r.mae >= p).length]));
  const ml = miss.map((x) => x.r.pnl).sort((a, b) => a - b);
  return { target_days: hit.length, target_pct: pct(hit.length, res.length), by_1000: at("10:00"), by_1100: at("11:00"), by_1300: at("13:00"),
    winners_dipped_first: dipped, misses_dipped: missDipped, misses: miss.length, miss_total: ml.reduce((a, b) => a + b, 0),
    miss_avg: ml.length ? Math.round(ml.reduce((a, b) => a + b, 0) / ml.length) : 0, miss_worst5: ml.slice(0, 5),
    miss_over_5000: ml.filter((v) => v <= -5000).length, miss_positive: ml.filter((v) => v > 0).length };
}

/** Entry slots. Direction: gap = 09:15 open vs previous close; bias = the 09:20 rule; trend = price now vs the day's open. */
export const SLOTS = [
  { name: "09:15 gap", at: "09:15", dir: "gap" }, { name: "09:30 bias", at: "09:30", dir: "bias" }, { name: "09:30 trend", at: "09:30", dir: "trend" },
  { name: "10:00 bias", at: "10:00", dir: "bias" }, { name: "10:00 trend", at: "10:00", dir: "trend" },
  { name: "14:30 bias", at: "14:30", dir: "bias" }, { name: "14:30 trend", at: "14:30", dir: "trend" },
] as const;
const toMin = (hhmm: string) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3);
const minus1 = (hhmm: string) => { const m = +hhmm.slice(0, 2) * 60 + +hhmm.slice(3) - 1; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };

Deno.serve(async (req) => {
  const store = new SupabaseStore();
  if (!(await store.checkCronSecret(req.headers.get("x-cron-secret")))) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({})) as Record<string, any>;
  try {
    if (body.action === "collect") {
      const from = String(body.from), to = String(body.to);
      const token = await store.getValidToken();
      if (!token) return json({ error: "no Upstox token" }, 412);
      const up = new Up(token);
      const holidays = new Set<string>(((await store.getConfig("holidays"))?.dates ?? []) as string[]);
      const expiries = (await up.expiries()).sort();
      const isTrading = (d: string) => (wd(d) < 5 && !holidays.has(d)) || expiries.includes(d);
      const prevTrading = (d: string) => { let p = addDays(d, -1); while (!isTrading(p)) p = addDays(p, -1); return p; };
      const { data: days, error } = await store.db.from("option_bt").select("date,extra").eq("test", "bias_day").gte("date", from).lte("date", to).order("date");
      if (error) throw new Error(error.message);
      const rows: Record<string, unknown>[] = [];
      for (const d of days ?? []) {
        const bias = d.extra?.B920 as "UP" | "DOWN" | null, p920 = d.extra?.p920 as number | null;
        if (!bias || p920 == null) continue;
        const side = bias === "UP" ? "CE" : "PE", strike = atmStrike(p920);
        const exp = pickExpiry(d.date, expiries, prevTrading);
        const base = { test: "hold_day", date: d.date, side, expiry: exp, entry_time: "09:21", exit_day: d.date, exit_time: "15:14" };
        if (!exp) { rows.push({ ...base, status: "SKIPPED", reason: "expiry not yet in expired data" }); continue; }
        const key = await up.key(exp, strike, side);
        if (!key) { rows.push({ ...base, status: "SKIPPED", reason: "strike not listed" }); continue; }
        const bars: Bar[] = (await up.optCandles(key, d.date)).map((k) => [candleSlot(k.t), k.o, k.h, k.l, k.c] as Bar)
          .filter((b) => b[0] >= "09:21" && b[0] <= "15:14");
        if (bars.length < 300 || bars[0][0] > "09:23") { rows.push({ ...base, status: "SKIPPED", reason: `thin data (${bars.length} bars)` }); continue; }
        const dte = Math.round((Date.parse(exp) - Date.parse(d.date)) / 86_400_000);
        rows.push({ ...base, status: "INFO", reason: `${bias} ${strike} ${side}`, legs: { key, strike }, entry_value: bars[0][1], exit_value: bars.at(-1)![4],
          extra: { bias, p920, strike, dte, bars } });
      }
      const del = await store.db.from("option_bt").delete().eq("test", "hold_day").gte("date", from).lte("date", to);
      if (del.error) throw new Error(del.error.message);
      if (rows.length) { const ins = await store.db.from("option_bt").insert(rows); if (ins.error) throw new Error(ins.error.message); }
      const n = rows.filter((r) => r.status === "INFO").length;
      await store.log("holdbt", "info", `holdbt collect ${from}..${to}: ${n} days, ${rows.length - n} skipped`);
      return json({ from, to, days: n, skipped: rows.filter((r) => r.status === "SKIPPED").map((r) => `${r.date} ${r.reason}`) });
    }
    if (body.action === "collect_tod") {
      const from = String(body.from), to = String(body.to);
      const token = await store.getValidToken();
      if (!token) return json({ error: "no Upstox token" }, 412);
      const up = new Up(token);
      const holidays = new Set<string>(((await store.getConfig("holidays"))?.dates ?? []) as string[]);
      const expiries = (await up.expiries()).sort();
      const isTrading = (d: string) => (wd(d) < 5 && !holidays.has(d)) || expiries.includes(d);
      const prevTrading = (d: string) => { let p = addDays(d, -1); while (!isTrading(p)) p = addDays(p, -1); return p; };
      const { data: days, error } = await store.db.from("option_bt").select("date,extra").eq("test", "bias_day").gte("date", from).lte("date", to).order("date");
      if (error) throw new Error(error.message);
      const rows: Record<string, unknown>[] = [], skipped: string[] = [];
      for (const d of days ?? []) {
        const exp = pickExpiry(d.date, expiries, prevTrading);
        if (!exp) { skipped.push(`${d.date} expiry not in expired data`); continue; }
        const nraw = (await up.get(`/v3/historical-candle/${enc("NSE_INDEX|Nifty 50")}/minutes/1/${d.date}/${d.date}`)).data?.candles ?? [];
        const nifty = new Map<string, { o: number; c: number }>((nraw as any[][]).map((x) => [candleSlot(String(x[0])), { o: +x[1], c: +x[4] }]));
        const open = nifty.get("09:15")?.o, pdc = d.extra?.lv?.PDC as number | undefined, bias = d.extra?.B920 as string | null;
        if (open == null || pdc == null) { skipped.push(`${d.date} no Nifty data`); continue; }
        const dte = Math.round((Date.parse(exp) - Date.parse(d.date)) / 86_400_000);
        const cache = new Map<string, Bar[]>();
        for (const sl of SLOTS) {
          const ref = sl.at === "09:15" ? open : nifty.get(minus1(sl.at))?.c;
          if (ref == null) continue;
          const up1 = sl.dir === "gap" ? (open > pdc ? true : open < pdc ? false : null) : sl.dir === "bias" ? (bias ? bias === "UP" : null) : (ref > open ? true : ref < open ? false : null);
          if (up1 == null) continue;
          const side = up1 ? "CE" : "PE", strike = atmStrike(ref), ck = `${strike}${side}`;
          if (!cache.has(ck)) {
            const key = await up.key(exp, strike, side);
            cache.set(ck, key ? (await up.optCandles(key, d.date)).map((k) => [candleSlot(k.t), k.o, k.h, k.l, k.c] as Bar) : []);
          }
          const bars = cache.get(ck)!.filter((b) => b[0] >= sl.at && b[0] <= "15:14");
          if (bars.length < 20 || toMin(bars[0][0]) - toMin(sl.at) > 2) { // the first trade must be within 2 minutes of the entry time
            skipped.push(`${d.date} ${sl.name} thin data`); continue;
          }
          rows.push({ test: "tod_day", date: d.date, side, expiry: exp, entry_time: sl.at, exit_day: d.date, exit_time: "15:14", status: "INFO",
            reason: sl.name, legs: { strike }, entry_value: bars[0][1], exit_value: bars.at(-1)![4], extra: { slot: sl.name, strike, dte, bars } });
        }
      }
      const del = await store.db.from("option_bt").delete().eq("test", "tod_day").gte("date", from).lte("date", to);
      if (del.error) throw new Error(del.error.message);
      for (let i = 0; i < rows.length; i += 100) { const ins = await store.db.from("option_bt").insert(rows.slice(i, i + 100)); if (ins.error) throw new Error(ins.error.message); }
      await store.log("holdbt", "info", `holdbt collect_tod ${from}..${to}: ${rows.length} rows, ${skipped.length} skipped`);
      return json({ from, to, rows: rows.length, skipped });
    }
    if (body.action === "sim_tod") {
      const all: { date: string; slot: string; bars: Bar[] }[] = [];
      for (let off = 0; ; off += 300) {
        const { data, error } = await store.db.from("option_bt").select("date,extra").eq("test", "tod_day").order("date").order("id").range(off, off + 299);
        if (error) throw new Error(error.message);
        for (const r of data ?? []) all.push({ date: r.date, slot: r.extra.slot, bars: r.extra.bars });
        if ((data ?? []).length < 300) break;
      }
      if (!all.length) return json({ error: "no tod_day rows — run collect_tod first" }, 400);
      const dates = [...new Set(all.map((x) => x.date))].sort(), split = dates[Math.floor(dates.length / 2)];
      const targets: number[] = body.targets ?? [10, 15, 20], stops: number[] = body.stops ?? [0, 5, 8, 10, 15, 20, 30];
      const out: Record<string, unknown>[] = [];
      // robustness: `slips` = ₹ slippage per side, `delays` = enter N minutes after the slot time (both default to the base case)
      const slips: number[] = body.slips ?? [0.5], delays: number[] = body.delays ?? [0];
      for (const sl of SLOTS.filter((x) => !body.slots || body.slots.includes(x.name))) {
        const days = all.filter((x) => x.slot === sl.name);
        for (const t of targets) for (const st of stops) for (const slip of slips) for (const dl of delays) {
          const res = days.map((d) => ({ date: d.date, r: simulateHold(d.bars.slice(dl), { plan: "X", sl: 0, pts: t, stopPts: st || undefined, slip }) })).filter((x) => x.r) as { date: string; r: HoldResult }[];
          const s = summarise("", res, split);
          out.push({ slot: sl.name, tgt: t, stop: st || "none", slip, delay: dl, n: s.days, total: s.total, avg: s.avg, win: s.win_pct, hit: res.filter((x) => x.r.legs[0].why === "TARGET").length,
            stopped: res.filter((x) => x.r.legs[0].why === "SL").length, amb: res.filter((x) => x.r.amb).length, worst: s.worst, dd: s.max_drawdown, h1: s.h1, h2: s.h2,
            streak: s.max_loss_streak, avg_entry: s.avg_entry });
        }
      }
      await store.log("holdbt", "info", `holdbt sim_tod: ${all.length} rows, ${out.length} results`);
      return json({ days: dates.length, first: dates[0], last: dates.at(-1), split, results: out });
    }
    if (body.action === "sim") {
      const { data, error } = await store.db.from("option_bt").select("date,side,extra").eq("test", "hold_day").eq("status", "INFO").order("date").range(0, 999);
      if (error) throw new Error(error.message);
      const days = (data ?? []).map((r) => ({ date: r.date as string, side: r.side as string, dte: r.extra.dte as number, bars: r.extra.bars as Bar[] }));
      if (!days.length) return json({ error: "no hold_day rows — run collect first" }, 400);
      const split = days[Math.floor(days.length / 2)].date;
      const cfgs: HoldCfg[] = Array.isArray(body.variants) ? body.variants : GRID;
      const out = cfgs.map((c) => {
        const res = days.map((d) => ({ date: d.date, side: d.side, dte: d.dte, r: simulateHold(d.bars, c) })).filter((x) => x.r) as
          { date: string; side: string; dte: number; r: HoldResult }[];
        const s = summarise(nameOf(c), res, split);
        const sub = (f: (x: typeof res[number]) => boolean) => { const p = res.filter(f); return { n: p.length, total: p.reduce((a, x) => a + x.r.pnl, 0) }; };
        return { ...s, per_lot_avg: c.plan === "B" ? Math.round(s.avg / 2) : s.avg, lots: c.plan === "B" ? 2 : 1,
          stop_rs_per_lot: Math.round(s.avg_entry * c.sl * 65), CE: sub((x) => x.side === "CE"), PE: sub((x) => x.side === "PE"),
          near_expiry: sub((x) => x.dte <= 2), far_expiry: sub((x) => x.dte > 2), ...(c.plan === "X" ? { x: xStats(res) } : {}) };
      });
      await store.log("holdbt", "info", `holdbt sim: ${days.length} days, ${cfgs.length} variants`, { first: days[0].date, last: days.at(-1)!.date, split });
      return json({ days: days.length, first: days[0].date, last: days.at(-1)!.date, split, results: out });
    }
    return json({ error: "action must be collect or sim" }, 400);
  } catch (e) {
    await store.log("holdbt", "error", `holdbt ${body.action} failed: ${(e as Error).message}`);
    return json({ error: (e as Error).message }, 500);
  }
});
