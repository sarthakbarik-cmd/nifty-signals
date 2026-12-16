import { computeLevels, selectExpiries } from "../functions/_shared/levels.ts";
import { impliedOpen, ladder, levelVerdict, morningBrief, planMessage, postMarket, scoreDay, sectorLine, vixLine } from "../functions/_shared/briefs.ts";
import { eq, ok } from "./helpers.ts";

// Real Mon 23 Nov 2026 levels (from Fri 20 Nov: H 25808.8, L 25345.2, C 25800.6) + real OI.
const LV = { ...computeLevels({ h: 25808.8, l: 25345.2, c: 25800.6 }, 20), based_on: "2026-11-20", maxCallOI: 26000, maxPutOI: 25000 };
const INST = selectExpiries([{ expiry: "2026-11-23", lot_size: 65 }, { expiry: "2026-12-01", lot_size: 65 }], "2026-11-23", new Set(["2026-11-24"]));
const PREV = { o: 25400, h: 25808.8, l: 25345.2, c: 25800.6 };
const SECT = [{ name: "IT", pct: 1.2 }, { name: "Pharma", pct: 0.8 }, { name: "Bank", pct: 0.1 }, { name: "Realty", pct: -1.5 }, { name: "Cons. Durables", pct: -1.1 }];
const GIFT = { ltp: 26120, prev_close: 26004.5, chg: 115.5, pct: 0.44, ts: "23-Nov-2026 08:44:42" };
const SHOW = Deno.env.get("SHOW_BRIEFS") === "1";

Deno.test("ladder: every level highest first, price marker in place, Fri names", () => {
  const l = ladder(LV, "Fri", { price: 25854.65, label: "NIFTY NOW" });
  eq(l.slice(0, 5), ["26,115  R2", "26,000  Call OI (resistance)", "25,958  R1", "▶️ 25,855  NIFTY NOW", "25,809  Fri high"]);
  eq(l.at(-1), "25,000  Put OI (support)");
  eq(ladder(LV, "Fri", { price: 24000, label: "x" }).at(-1), "▶️ 24,000  x");
});

Deno.test("VIX and sector lines", () => {
  eq(vixLine({ last: 14.4325, chg: -0.6275, pct: -4.17 }), "India VIX 14.43 (−4.17%) · falling = calmer");
  eq(vixLine(null), "India VIX: n/a");
  eq(sectorLine(SECT), "Sectors ▲ IT +1.20%, Pharma +0.80% · ▼ Realty −1.50%, Cons. Durables −1.10%");
  eq(sectorLine([]), "Sectors: n/a");
});

Deno.test("09:09 morning brief: pre-open price, where it opens, bias, levels; no GIFT when the price is known", () => {
  const r = morningBrief({ today: "2026-11-23", prevDate: "2026-11-20", lv: LV, prev: PREV, prevChg: 120.4, price: 25700, gift: GIFT,
    vix: { last: 14.43, chg: 0, pct: 0 }, sectors: SECT, fii: null, login: true, notes: ["🔓 F&O unlocked for today."] });
  if (SHOW) console.log(`\n${r.text}\n`);
  eq([r.bias, r.source, r.open], ["none", "preopen", 25700]);
  for (const s of ["🌅 MORNING · Mon 23 Nov", "NIFTY Fri 20 Nov: 25,801 (+120 · +0.47%) · range 25,345 – 25,809 · closed near the high",
    "Opens ~25,700 · gap down −101 (−0.39%)", "Opens between Pivot 25,652 and CPR top 25,726", "⚪ If it stays here: NO TRADE ZONE — inside the CPR zone",
    "▶️ 25,700  opens", "🔓 F&O unlocked for today.", "Confirmed bias at 09:20."]) ok(r.text.includes(s), `missing: ${s}\n${r.text}`);
  ok(!r.text.includes("GIFT") && !r.text.includes("not logged in") && !r.text.includes("hint"), r.text);
});

Deno.test("09:09 morning brief without Upstox: GIFT line + not-logged-in line", () => {
  const r = morningBrief({ today: "2026-11-23", prevDate: "2026-11-20", lv: LV, prev: PREV, prevChg: null, price: null, gift: GIFT,
    vix: null, sectors: null, fii: null, login: false });
  if (SHOW) console.log(`\n${r.text}\n`);
  eq(Math.round(impliedOpen(LV.PDC, GIFT)), 25915);
  eq([r.bias, r.source], ["bull", "gift"]);
  for (const s of ["GIFT Nifty +116 (+0.44%) → may open near 25,915 (gap up ~115)", "▶️ 25,915  likely open", "⚠️ Upstox not logged in — approve it for the 09:20 plan"])
    ok(r.text.includes(s), `missing: ${s}\n${r.text}`);
  const n = morningBrief({ today: "2026-11-23", prevDate: "2026-11-20", lv: LV, prev: PREV, prevChg: null, price: null, gift: null, vix: null, sectors: null, fii: null, login: false });
  eq(n.bias, null);
  ok(n.text.includes("Opening price not available yet.") && !n.text.includes("▶️"), n.text);
});

Deno.test("09:20 plan: same bias rule, ladder, fits a photo caption", () => {
  const { text, bias } = planMessage("2026-11-23", LV, 25854.65, INST);
  if (SHOW) console.log(`\n${text}\n`);
  eq(bias, "bull");
  for (const s of ["📊 NIFTY PLAN · Mon 23 Nov · 09:20", "Nifty 25,855 (+54 · +0.21% vs Fri close)", "🟢 BIAS: BULLISH — price is above the CPR zone",
    "Only CALL (CE) signals today.", "▶️ 25,855  NIFTY NOW", "🚫 Stay out: 25,577 – 25,726 (CPR) · 25,781 – 25,821 (near Fri close)",
    "📅 Options: use 1 Dec expiry (today is expiry day) · lot size 65"]) ok(text.includes(s), `missing: ${s}\n${text}`);
  ok(text.length <= 1024, `caption too long: ${text.length}`);
  ok(planMessage("2026-11-23", LV, 25650, INST).text.includes("⚪ NO TRADE right now — Nifty is inside the CPR zone"));
  ok(planMessage("2026-11-23", LV, 25400, null).text.includes("Only PUT (PE) signals today."));
});

Deno.test("level verdicts", () => {
  const d = { o: 25850, h: 25990, l: 25790, c: 25900 };
  eq(levelVerdict("res", "R1", 25958, d), "Resistance R1 25,958 → held ✓ (touched, closed below)");
  eq(levelVerdict("res", "R2", 26115, d), "Resistance R2 26,115 → not reached (high 25,990)");
  eq(levelVerdict("sup", "Fri high", 25809, d), "Support Fri high 25,809 → held ✓ (touched, closed above)");
  eq(levelVerdict("sup", "S1", 25880, { ...d, c: 25850 }), "Support S1 25,880 → broke ✗ (closed below)");
});

Deno.test("16:00 evening: your day first, close, scorecard, next day's ladder, data line", () => {
  const day = { o: 25850, h: 25990, l: 25790, c: 25900 };
  const score = scoreDay(LV, 25854.65, 25910, "bull", 99.4);
  eq([score.res?.name, score.sup?.name, score.bias920], ["R1", "Fri high", "bull"]);
  const next = { ...computeLevels(day, 20), based_on: "2026-11-23", maxCallOI: 26000, maxPutOI: 25500 };
  const text = postMarket({ today: "2026-11-23", day, chg: 99.4, vix: { last: 14.1, chg: -0.3, pct: -2.08 }, sectors: SECT, score,
    yourDay: ["Upstox +₹1,152 (3 trades) · Practice −₹200 (1)"], next: "2026-11-25", nextLv: next, skipped: ["Tue 24 Nov"], data: "ok" });
  if (SHOW) console.log(`\n${text}\n`);
  for (const s of ["🌇 EVENING · Mon 23 Nov", "NIFTY 25,900 (+99 · +0.39%)", "Open 25,850 · High 25,990 · Low 25,790 · closed mid-range",
    "Opening bias BULLISH → day +99 ✓", "09:20 BULLISH at 25,855 → 15:15 25,910: +55 pts ✓", "Resistance R1 25,958 → held ✓",
    "Support Fri high 25,809 → held ✓", "YOUR DAY", "NEXT: Wed 25 Nov  (Tue 24 Nov: market holiday)", "25,900  today's close", "(near today's close)", "✅ Data complete"])
    ok(text.includes(s), `missing: ${s}\n${text}`);
  ok(postMarket({ today: "2026-11-23", day, chg: null, vix: null, sectors: null, score: null, yourDay: [], next: null, nextLv: null, skipped: [], data: "error" })
    .includes("❌ Next day's levels missing"));
});

import { parseGift } from "../functions/_shared/gift.ts";
Deno.test("GIFT Nifty: near-month NIFTY future from NSE IX's derivatives watch", () => {
  const row = (exp: string, ltp: number, close: number) => ({ INSTRUMENTTYPE: "FUTIDX", SYMBOL: "NIFTY", EXPIRYDATE: exp, LASTPRICE: ltp, CHANGE: ltp - close, PERCHANGE: 0.42, CLOSE: close, TIMESTMP: "09-Dec-2026 18:42:30" });
  eq(parseGift({ data: [row("25-Jan-2027", 26205.5, 26205.5), row("29-Dec-2026", 26113, 26004.5), { ...row("29-Dec-2026", 1, 1), SYMBOL: "BANKNIFTY" }] }),
    { ltp: 26113, prev_close: 26004.5, chg: 108.5, pct: 0.42, ts: "09-Dec-2026 18:42:30" });
  eq(parseGift({ data: [] }), null);
  eq(parseGift(null), null);
});

import { splitText } from "../functions/_shared/notify.ts";
Deno.test("evening: your day comes before the market; long Telegram text splits at line breaks", () => {
  const day = { o: 25850, h: 25990, l: 25790, c: 25900 };
  const t = postMarket({ today: "2026-11-23", day, chg: 99.4, vix: null, sectors: null, score: null, yourDay: ["1️⃣ REAL · Upstox +₹1,152"], next: null, nextLv: null, skipped: [], data: "ok" });
  ok(t.indexOf("YOUR DAY") < t.indexOf("NIFTY 25,900"), t);
  const long = Array.from({ length: 300 }, (_, i) => `line ${i} ${"x".repeat(20)}`).join("\n");
  const parts = splitText(long);
  ok(parts.length === 3 && parts.every((p) => p.length <= 4000) && parts.join("\n") === long);
  eq(splitText("short"), ["short"]);
});
