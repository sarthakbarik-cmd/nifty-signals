// Daily Nifty briefs (pure). Owner approved 9 Dec 2026: Nifty only · 08:45 pre-market · 09:09 pre-open ·
// 09:20 plan (bias still decided at 09:20, rules unchanged) · 16:00 post-market with a scorecard.
// Plain text (no Telegram markup). Levels are shown as one ladder, highest first, with the price marked.
import type { LevelsDoc } from "./jobs.ts";
import type { ExpiryCache } from "./levels.ts";
import { type Bias, biasOf, cprWidthLine, dayLabel, dayShort, type LevelsWithOi } from "./messages.ts";

export const LINE = "━━━━━━━━━━━━━━";
const F = (x: number) => Math.round(x).toLocaleString("en-IN");
const sgn = (x: number) => (x > 0 ? "+" : x < 0 ? "−" : "");
const P = (x: number) => `${sgn(x)}${F(Math.abs(x))}`;
const pct = (x: number) => `${sgn(x)}${Math.abs(x).toFixed(2)}%`;

export interface Ohlc { o: number; h: number; l: number; c: number }
export interface Move { last: number; chg: number; pct: number }
export interface Sector { name: string; pct: number }
export interface Gift { ltp: number; prev_close: number; chg: number; pct: number; ts: string }

export const SECTORS: Record<string, string> = {
  "NSE_INDEX|Nifty Bank": "Bank", "NSE_INDEX|Nifty Fin Service": "Fin Services", "NSE_INDEX|Nifty IT": "IT",
  "NSE_INDEX|Nifty Auto": "Auto", "NSE_INDEX|Nifty FMCG": "FMCG", "NSE_INDEX|Nifty Pharma": "Pharma",
  "NSE_INDEX|Nifty Metal": "Metal", "NSE_INDEX|Nifty Realty": "Realty", "NSE_INDEX|Nifty Energy": "Energy",
  "NSE_INDEX|Nifty Media": "Media", "NSE_INDEX|Nifty PSU Bank": "PSU Bank", "NSE_INDEX|NIFTY CONSR DURBL": "Cons. Durables",
};
export const VIX_KEY = "NSE_INDEX|India VIX";

const BIAS_WORD: Record<Bias, string> = { bull: "BULLISH", bear: "BEARISH", none: "NO TRADE ZONE" };
const BIAS_ICON: Record<Bias, string> = { bull: "🟢", bear: "🔴", none: "⚪" };

// ------------------------------------------------------------------ building blocks
/** Every level, highest first, with the price inserted as a marker line. */
export function levelItems(lv: LevelsWithOi, prevShort: string): { v: number; name: string }[] {
  const items: { v: number; name: string }[] = [
    { v: lv.R2, name: "R2" }, { v: lv.R1, name: "R1" }, { v: lv.S1, name: "S1" }, { v: lv.S2, name: "S2" },
    { v: lv.TC, name: "CPR top" }, { v: lv.P, name: "Pivot" }, { v: lv.BC, name: "CPR bottom" },
    { v: lv.PDH, name: `${prevShort} high` }, { v: lv.PDL, name: `${prevShort} low` }, { v: lv.PDC, name: `${prevShort} close` },
  ];
  if (lv.maxCallOI != null) items.push({ v: lv.maxCallOI, name: "Call OI (resistance)" });
  if (lv.maxPutOI != null) items.push({ v: lv.maxPutOI, name: "Put OI (support)" });
  return items.sort((a, b) => b.v - a.v);
}
export function ladder(lv: LevelsWithOi, prevShort: string, mark: { price: number; label: string } | null): string[] {
  const items = levelItems(lv, prevShort);
  const out: string[] = [];
  let marked = false;
  for (const it of items) {
    if (mark && !marked && mark.price >= it.v) { out.push(`▶️ ${F(mark.price)}  ${mark.label}`); marked = true; }
    out.push(`${F(it.v)}  ${it.name}`);
  }
  if (mark && !marked) out.push(`▶️ ${F(mark.price)}  ${mark.label}`);
  return out;
}

export function stayOut(lv: LevelsDoc, prevShort: string): string {
  const nt = lv.no_trade;
  return `🚫 Stay out: ${F(nt.cpr_low)} – ${F(nt.cpr_high)} (CPR) · ${F(nt.pdc_low)} – ${F(nt.pdc_high)} (near ${prevShort} close)`;
}

export function vixLine(v: Move | null): string {
  if (!v) return "India VIX: n/a";
  const mood = v.pct <= -2 ? " · falling = calmer" : v.pct >= 2 ? " · rising = more nervous" : "";
  return `India VIX ${v.last.toFixed(2)} (${pct(v.pct)})${mood}`;
}

export function sectorLine(s: Sector[] | null): string {
  if (!s || s.length < 4) return "Sectors: n/a";
  const sorted = [...s].sort((a, b) => b.pct - a.pct);
  const up = sorted.filter((x) => x.pct > 0).slice(0, 2), dn = sorted.filter((x) => x.pct < 0).reverse().slice(0, 2);
  const f = (xs: Sector[]) => xs.map((x) => `${x.name} ${pct(x.pct)}`).join(", ");
  return `Sectors ▲ ${up.length ? f(up) : "none"} · ▼ ${dn.length ? f(dn) : "none"}`;
}

export function closeWhere(d: Ohlc): string {
  const r = d.h - d.l;
  if (r <= 0) return "";
  const k = (d.c - d.l) / r;
  return k >= 0.67 ? "closed near the high" : k <= 0.33 ? "closed near the low" : "closed mid-range";
}

/** Nifty's likely open from GIFT Nifty's move since its own previous close (GIFT is a future, so only its move is used). */
export const impliedOpen = (pdc: number, g: Gift) => pdc * (g.ltp / g.prev_close);

// ------------------------------------------------------------------ 08:45 pre-market
export interface PremarketIn {
  today: string; prevDate: string; lv: LevelsWithOi; prev: Ohlc; prevChg: number | null;
  vix: Move | null; sectors: Sector[] | null; gift: Gift | null; fii: string | null; login: boolean;
  cpr?: { narrow?: number; wide?: number };
}
export function premarketReport(x: PremarketIn): { text: string; expected: Bias | null; implied: number | null } {
  const ps = dayShort(x.prevDate);
  const chg = x.prevChg != null ? ` (${P(x.prevChg)} · ${pct((x.prevChg / (x.prev.c - x.prevChg)) * 100)})` : "";
  const lines = [
    `🌅 PRE-MARKET · ${dayLabel(x.today)}`, LINE,
    `NIFTY ${dayLabel(x.prevDate)}: ${F(x.prev.c)}${chg}`,
    `Range ${F(x.prev.l)} – ${F(x.prev.h)} · ${closeWhere(x.prev)}`,
    vixLine(x.vix), sectorLine(x.sectors), LINE,
  ];
  let expected: Bias | null = null, implied: number | null = null;
  if (x.gift) {
    implied = impliedOpen(x.lv.PDC, x.gift);
    const b = biasOf(x.lv, implied);
    expected = b.bias;
    const gap = implied - x.lv.PDC;
    lines.push(`GIFT Nifty ${F(x.gift.ltp)} (${P(x.gift.chg)} · ${pct(x.gift.pct)}) at ${x.gift.ts.slice(-8, -3)}`,
      `→ Nifty may open near ${F(implied)} (${Math.abs(gap) < 20 ? "flat" : gap > 0 ? `gap up ~${F(gap)}` : `gap down ~${F(-gap)}`})`,
      `${BIAS_ICON[b.bias]} EXPECTED BIAS: ${BIAS_WORD[b.bias]} — that open would be ${b.where}`);
  } else {
    lines.push("GIFT Nifty: n/a — no expected bias this morning");
  }
  lines.push("Confirmed bias at 09:20 from the live price.", LINE, "LEVELS", ...ladder(x.lv, ps, implied != null ? { price: implied, label: "likely open" } : null),
    stayOut(x.lv, ps), cprWidthLine(x.lv, x.cpr?.narrow, x.cpr?.wide));
  if (x.fii) lines.push(LINE, x.fii);
  lines.push(LINE, x.login ? "Upstox: ✅ logged in" : "Upstox: ⏳ not approved yet — approve it for the 09:09 opening update");
  return { text: lines.join("\n"), expected, implied };
}

// ------------------------------------------------------------------ 09:09 pre-open
export interface PreopenIn { today: string; lv: LevelsWithOi; price: number | null; vix: Move | null; expected: Bias | null }
export function preopenMessage(x: PreopenIn): { text: string; bias: Bias | null } {
  const ps = dayShort(x.lv.based_on);
  if (x.price == null) return { text: `🔔 PRE-OPEN · ${dayLabel(x.today)}\nThe opening price isn't available yet. The 09:20 plan follows as usual.`, bias: null };
  const gap = x.price - x.lv.PDC, b = biasOf(x.lv, x.price);
  const all = levelItems(x.lv, ps);
  const above = all.filter((l) => l.v > x.price!).at(-1), below = all.find((l) => l.v <= x.price!);
  const where = above && below ? `between ${below.name} ${F(below.v)} and ${above.name} ${F(above.v)}`
    : above ? `below everything — next level ${above.name} ${F(above.v)}` : below ? `above everything — last level ${below.name} ${F(below.v)}` : "";
  const vs = x.expected == null ? "" : x.expected === b.bias ? ` (same as 08:45 ✓)` : ` (08:45 expected ${BIAS_WORD[x.expected]})`;
  const lines = [
    `🔔 PRE-OPEN · ${dayLabel(x.today)}`,
    `Nifty opens ~${F(x.price)} · ${Math.abs(gap) < 20 ? "flat" : gap > 0 ? "gap up" : "gap down"} ${P(gap)} (${pct((gap / x.lv.PDC) * 100)}) vs ${ps} close ${F(x.lv.PDC)}`,
    `Opens ${where}`,
    `${BIAS_ICON[b.bias]} If it stays here: ${BIAS_WORD[b.bias]} — ${b.where}${vs}`,
  ];
  if (x.vix) lines.push(vixLine(x.vix));
  lines.push("Confirmed bias at 09:20.");
  return { text: lines.join("\n"), bias: b.bias };
}

// ------------------------------------------------------------------ 09:20 plan
function expiryLine(today: string, inst: ExpiryCache): string {
  const exp = dayLabel(inst.trade_expiry).slice(4);
  if (!inst.rolled_to_next) return `📅 Options: use ${exp} expiry · lot size ${inst.lot_size}`;
  const why = today === inst.current_expiry ? "today is expiry day" : "the next trading day is expiry day";
  return `📅 Options: use ${exp} expiry (${why}) · lot size ${inst.lot_size}`;
}
export function planMessage(
  today: string, lv: LevelsWithOi, price: number, inst: ExpiryCache | null, cfg: { narrow?: number; wide?: number } = {},
): { text: string; bias: Bias } {
  const ps = dayShort(lv.based_on);
  const { bias, where } = biasOf(lv, price);
  const gap = price - lv.PDC;
  const head = bias === "bull" ? `🟢 BIAS: BULLISH — price is ${where}\n   Only CALL (CE) signals today.`
    : bias === "bear" ? `🔴 BIAS: BEARISH — price is ${where}\n   Only PUT (PE) signals today.`
    : `⚪ NO TRADE right now — Nifty is ${where}\n   Signals start only after it leaves the stay-out zone.`;
  const lines = [
    `📊 NIFTY PLAN · ${dayLabel(today)} · 09:20`,
    `Nifty ${F(price)} (${P(gap)} · ${pct((gap / lv.PDC) * 100)} vs ${ps} close)`, LINE, head, LINE, "LEVELS",
    ...ladder(lv, ps, { price, label: "NIFTY NOW" }), stayOut(lv, ps), cprWidthLine(lv, cfg.narrow, cfg.wide),
  ];
  if (inst) lines.push(expiryLine(today, inst));
  return { text: lines.join("\n"), bias };
}

// ------------------------------------------------------------------ 16:00 post-market
/** What happened at a level: resistance above the 09:20 price, support below it. */
export function levelVerdict(kind: "res" | "sup", name: string, v: number, d: Ohlc): string {
  if (kind === "res") {
    if (d.h < v) return `Resistance ${name} ${F(v)} → not reached (high ${F(d.h)})`;
    return d.c > v ? `Resistance ${name} ${F(v)} → broke ✗ (closed above)` : `Resistance ${name} ${F(v)} → held ✓ (touched, closed below)`;
  }
  if (d.l > v) return `Support ${name} ${F(v)} → not reached (low ${F(d.l)})`;
  return d.c < v ? `Support ${name} ${F(v)} → broke ✗ (closed below)` : `Support ${name} ${F(v)} → held ✓ (touched, closed above)`;
}

export interface Score {
  expected: Bias | null; dayChg: number | null;
  bias920: Bias | null; p920: number | null; p1515: number | null;
  res: { name: string; v: number } | null; sup: { name: string; v: number } | null;
}
/** Scorecard inputs from today's levels, the 09:20 price and the day. */
export function scoreDay(lv: LevelsWithOi, p920: number | null, p1515: number | null, expected: Bias | null, dayChg: number | null): Score {
  const ps = dayShort(lv.based_on);
  const all = levelItems(lv, ps).filter((l) => !/Pivot|close/.test(l.name));
  const res = p920 != null ? all.filter((l) => l.v > p920).at(-1) ?? null : null;
  const sup = p920 != null ? all.find((l) => l.v < p920) ?? null : null;
  return { expected, dayChg, bias920: p920 != null ? biasOf(lv, p920).bias : null, p920, p1515, res, sup };
}
export function scoreLines(s: Score, d: Ohlc): string[] {
  const out: string[] = [];
  const dir = (b: Bias, mv: number) => (b === "none" ? "" : (b === "bull") === (mv > 0) ? " ✓" : " ✗");
  if (s.expected && s.dayChg != null) out.push(`08:45 expected ${BIAS_WORD[s.expected]} → day ${P(s.dayChg)}${dir(s.expected, s.dayChg)}`);
  else out.push("08:45 expected bias: none (no GIFT Nifty)");
  if (s.bias920 && s.p920 != null && s.p1515 != null) {
    const mv = s.p1515 - s.p920;
    out.push(s.bias920 === "none" ? `09:20 NO TRADE ZONE at ${F(s.p920)} → 15:15 ${F(s.p1515)} (${P(mv)})`
      : `09:20 ${BIAS_WORD[s.bias920]} at ${F(s.p920)} → 15:15 ${F(s.p1515)}: ${P((s.bias920 === "bull" ? 1 : -1) * mv)} pts${dir(s.bias920, mv)}`);
  }
  if (s.res) out.push(levelVerdict("res", s.res.name, s.res.v, d));
  if (s.sup) out.push(levelVerdict("sup", s.sup.name, s.sup.v, d));
  return out;
}

export interface PostIn {
  today: string; day: Ohlc; chg: number | null; vix: Move | null; sectors: Sector[] | null;
  score: Score | null; yourDay: string[]; next: string | null; nextLv: LevelsWithOi | null; skipped: string[];
  data: "ok" | "warn" | "error" | null; cpr?: { narrow?: number; wide?: number };
}
export function postMarket(x: PostIn): string {
  const chg = x.chg != null ? ` (${P(x.chg)} · ${pct((x.chg / (x.day.c - x.chg)) * 100)})` : "";
  const lines = [
    `🌇 POST-MARKET · ${dayLabel(x.today)}`, LINE,
    `NIFTY ${F(x.day.c)}${chg}`,
    `Open ${F(x.day.o)} · High ${F(x.day.h)} · Low ${F(x.day.l)} · ${closeWhere(x.day)}`,
    vixLine(x.vix), sectorLine(x.sectors),
  ];
  if (x.score) lines.push(LINE, "SCORECARD", ...scoreLines(x.score, x.day));
  if (x.yourDay.length) lines.push(LINE, "YOUR DAY", ...x.yourDay);
  if (x.next && x.nextLv) {
    lines.push(LINE, `NEXT: ${dayLabel(x.next)}${x.skipped.length ? `  (${x.skipped.join(", ")}: market holiday)` : ""}`,
      ...ladder(x.nextLv, "today's", null), stayOut(x.nextLv, "today's"), cprWidthLine(x.nextLv, x.cpr?.narrow, x.cpr?.wide),
      "Bias decided at 09:20 from the live price.");
  } else lines.push(LINE, "❌ Next day's levels missing — fetch today on the Data tab.");
  lines.push(LINE, x.data === "ok" ? "✅ Data complete" : x.data === "warn" ? "⚠️ Data saved with small differences (see the 15:45 alert)"
    : x.data === "error" ? "❌ Data has problems (see the 15:45 alert)" : "⚠️ Data check not found");
  return lines.join("\n");
}
