import { emaTrades, openAt } from "../functions/_shared/emax.ts";
import type { Candle } from "../functions/_shared/candles.ts";
import { eq, ok } from "./helpers.ts";

const pad = (n: number) => String(n).padStart(2, "0");
/** 1-min candles for a day from a price function of minute index (0 = 09:15). */
function day(date: string, price: (i: number) => number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < 375; i++) {
    const m = 555 + i, p = price(i), q = price(i + 1);
    out.push({ t: `${date}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00+05:30`, o: p, h: Math.max(p, q), l: Math.min(p, q), c: q });
  }
  return out;
}

Deno.test("EMA cross: up-trend then down-trend → CE then reverse to PE, flat at 15:15", () => {
  const warm = day("2026-11-26", () => 24000);
  // falls until 10:30, rises until 12:30, falls after
  const d = day("2026-11-27", (i) => i < 75 ? 24000 - i * 2 : i < 195 ? 23850 + (i - 75) * 3 : 24210 - (i - 195) * 3);
  const t = emaTrades([...warm, ...d], new Set(["2026-11-27"]), { name: "T", tf: 5, fast: 9, slow: 21 });
  ok(t.length >= 2);
  eq([t[0].side, t[0].reason, t[1].side], ["CE", "CROSS", "PE"]);
  eq(t[0].exit_min, t[1].entry_min); // stop-and-reverse at the same bar
  eq([t[t.length - 1].exit_min, t[t.length - 1].reason], ["15:15", "TIME"]);
  ok(t.every((x) => x.entry_min >= "09:30" && x.entry_min <= "14:45"));
});

Deno.test("EMA cross: trend filter blocks counter-trend side; max trades caps entries", () => {
  const warm = day("2026-11-26", (i) => 23000 + i * 2); // long up-trend → EMA200 far below
  const d = day("2026-11-27", (i) => 23750 + 40 * Math.sin(i / 12)); // chop above the trend line
  const all = [...warm, ...d], days = new Set(["2026-11-27"]);
  const base = emaTrades(all, days, { name: "A", tf: 5, fast: 9, slow: 21 });
  const filt = emaTrades(all, days, { name: "B", tf: 5, fast: 9, slow: 21, trend: 200 });
  const capped = emaTrades(all, days, { name: "C", tf: 5, fast: 9, slow: 21, maxTrades: 3 });
  ok(base.some((x) => x.side === "PE"));
  ok(filt.length > 0 && filt.every((x) => x.side === "CE"));
  ok(capped.length <= 3 && base.length > 3);
});

Deno.test("openAt: open of the decision minute, else last close before it", () => {
  const c = day("2026-11-27", (i) => 100 + i);
  eq(openAt(c, "2026-11-27", "09:20"), 105);
  eq(openAt(c.filter((x) => !x.t.includes("T09:20")), "2026-11-27", "09:20"), 105);
  eq(openAt(c, "2026-11-28", "09:20"), null);
});

Deno.test("carry: takes the EMA side at 09:30 without a fresh cross, then stays in", () => {
  const warm = day("2026-11-26", (i) => 23000 + i * 2);
  const d = day("2026-11-27", (i) => 23760 + i * 0.5);
  const all = [...warm, ...d], days = new Set(["2026-11-27"]);
  eq(emaTrades(all, days, { name: "F", tf: 15, fast: 20, slow: 50 }).length, 0);
  const c = emaTrades(all, days, { name: "C", tf: 15, fast: 20, slow: 50, carry: true });
  eq(c.map((x) => [x.side, x.entry_min, x.exit_min, x.reason]), [["CE", "09:30", "15:15", "TIME"]]);
});
