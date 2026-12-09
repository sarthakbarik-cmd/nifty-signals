// GIFT Nifty from NSE IX's public "derivatives watch" (the exchange's own website; free, no login).
// Near-month NIFTY index future. Context only — never used by any rule.
import type { Gift } from "./briefs.ts";

export const GIFT_URL = "https://www.nseix.com/api/derivatives-watch?inst_type1=IDX&inst_type2=STK&type=live";
const MON: Record<string, number> = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const ymd = (s: string) => { const [d, m, y] = s.split("-"); return Number(y) * 10000 + (MON[m] ?? 0) * 100 + Number(d); };

/** Near-month NIFTY future from the response body, or null. */
export function parseGift(body: unknown): Gift | null {
  const rows = ((body as { data?: unknown[] })?.data ?? []) as Record<string, any>[];
  const fut = rows.filter((r) => r.SYMBOL === "NIFTY" && r.INSTRUMENTTYPE === "FUTIDX" && Number(r.LASTPRICE) > 0)
    .sort((a, b) => ymd(String(a.EXPIRYDATE)) - ymd(String(b.EXPIRYDATE)))[0];
  if (!fut || !(Number(fut.CLOSE) > 0)) return null;
  return { ltp: Number(fut.LASTPRICE), prev_close: Number(fut.CLOSE), chg: Number(fut.CHANGE), pct: Number(fut.PERCHANGE), ts: String(fut.TIMESTMP ?? "") };
}

export async function fetchGift(f: typeof fetch = fetch): Promise<Gift | null> {
  const r = await f(GIFT_URL, { headers: { "User-Agent": "Mozilla/5.0", Referer: "https://www.nseix.com/", Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`NSE IX HTTP ${r.status}`);
  return parseGift(await r.json());
}
