import { lotFor, shadowCutoff, shadowRow, simulateShadow, SHADOW_PLANS } from "../functions/_shared/tradeshadow.ts";
import { eq, ok } from "./helpers.ts";

const D = "2026-12-08";
const k = (m: string, o: number, h: number, l: number, c: number) => ({ t: `${D}T${m}:00+05:30`, o, h, l, c });
const [A, B, C] = SHADOW_PLANS;

Deno.test("lot sizes and cut-off", () => {
  eq([lotFor("NIFTY26D0825700CE"), lotFor("MIDCPNIFTY26DEC14800CE"), lotFor("FINNIFTY 30000 CE 29 DEC 26"), lotFor("SENSEX26D0383700CE"), lotFor("BANKNIFTY 66500 CE")],
    [65, 120, 60, null, null]);
  eq([shadowCutoff("09:25"), shadowCutoff("11:45"), shadowCutoff("12:00"), shadowCutoff("13:10")], ["11:59", "11:59", "15:14", "15:14"]);
});

Deno.test("target, stop (stop first in a shared minute), entry minute ignored", () => {
  const cs = [k("09:25", 200, 260, 150, 200), k("09:26", 200, 221, 195, 220), k("09:27", 220, 231, 218, 230)];
  eq(simulateShadow(cs, 200, "09:25", B, 65)!.why, "TARGET"); // +20 at 09:26
  eq(simulateShadow(cs, 200, "09:25", A, 65)!.at, "09:27");    // +30 at 09:27
  const both = [k("09:26", 200, 231, 184, 200)];
  const r = simulateShadow(both, 200, "09:25", A, 65)!;
  eq([r.why, r.exit], ["STOP", 184.5]);
});

Deno.test("time exit: 11:59 close before noon, day close after noon", () => {
  const cs = [k("11:58", 100, 101, 99, 100), k("11:59", 100, 104, 99, 103), k("12:00", 103, 140, 103, 139), k("15:14", 90, 91, 89, 90)];
  eq(simulateShadow(cs, 100, "11:57", C, 65)!.exit, 102.5);
  const pm = [k("12:31", 100, 101, 99, 100), k("15:14", 110, 111, 109, 110)];
  eq([simulateShadow(pm, 100, "12:30", C, 65)!.at, simulateShadow(pm, 100, "12:30", C, 65)!.exit], ["15:14", 109.5]);
});

Deno.test("shadowRow: per-lot compare, skips other indices", () => {
  const t = { date: D, seq: 3, symbol: "NIFTY26D1526000CE", instrument_token: "NSE_FO|52818", qty: 130, entry_at: `${D} 09:55:54`, exit_at: `${D} 10:04:42`,
    entry_price: 211.75, exit_price: 214.35, status: "CLOSED" };
  const row = shadowRow(t, [k("09:56", 212, 215, 210.25, 214), k("10:30", 260, 300, 255, 290)]) as any;
  eq([row.status, row.lots, row.you.pts, row.plans.A.why, row.plans.B.exit], ["OK", 2, 2.6, "TARGET", 231.75]);
  ok(row.you.rs < 169 && row.you.rs > 50, String(row.you.rs)); // ₹169 gross − charges
  eq((shadowRow({ ...t, symbol: "SENSEX26D0383700CE" }, []) as any).status, "SKIPPED");
});
