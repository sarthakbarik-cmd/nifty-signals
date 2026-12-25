import { assertAlmostEquals, assertEquals } from "jsr:@std/assert@1";
import { bsPrice, deltaFromPrice, type Leg, pickWing, walkIC } from "../functions/_shared/ic.ts";

Deno.test("deltaFromPrice recovers the Black-Scholes delta", () => {
  const S = 25000, K = 25800, T = 45 / 365, px = bsPrice(S, K, T, 0.13, "CE");
  const d = deltaFromPrice(px, S, K, T, "CE")!;
  assertEquals(d > 0.15 && d < 0.35, true);
  const p = deltaFromPrice(bsPrice(S, 24200, T, 0.15, "PE"), S, 24200, T, "PE")!;
  assertEquals(p > 0.1 && p < 0.35, true);
  assertEquals(deltaFromPrice(10, S, 24000, T, "CE"), null); // below intrinsic
});

Deno.test("pickWing: short nearest 0.30, hedge nearest 0.16 and further out", () => {
  const c = [25100, 25300, 25500, 25700, 25900].map((strike, i) => ({ strike, px: 100 - i * 20, delta: [0.45, 0.33, 0.24, 0.17, 0.11][i], key: String(strike) }));
  const w = pickWing(c, "CE")!;
  assertEquals(w.short.strike, 25300); assertEquals(w.long.strike, 25700);
});

const legs: Leg[] = [
  { key: "sc", strike: 25800, type: "CE", side: "S", entry: 100 }, { key: "bc", strike: 26200, type: "CE", side: "B", entry: 40 },
  { key: "sp", strike: 24200, type: "PE", side: "S", entry: 100 }, { key: "bp", strike: 23800, type: "PE", side: "B", entry: 40 },
]; // credit 120
const bar = (d: string, c: number, h = c) => ({ d, o: c, h, l: c, c });
const noIntraday = () => Promise.resolve(new Map());

Deno.test("walkIC: decay to 35% of credit → TARGET profit", async () => {
  const days = new Map([["sc", [bar("2026-01-02", 60), bar("2026-01-05", 28)]], ["bc", [bar("2026-01-02", 20), bar("2026-01-05", 8)]],
    ["sp", [bar("2026-01-02", 60), bar("2026-01-05", 28)]], ["bp", [bar("2026-01-02", 20), bar("2026-01-05", 8)]]]);
  const r = await walkIC(legs, days, "2026-01-01", { mode: "LEG", stopMult: 2.25, targetFrac: 0.65, exitDay: "2026-01-20", slip: 0 }, 65, noIntraday);
  assertEquals(r.reason, "TARGET"); assertEquals(r.exitDay, "2026-01-05"); assertAlmostEquals(r.exitValue, 40); // 28+28-8-8 ≤ 0.35 × 120
  assertAlmostEquals(r.pnl, (120 - 40) * 65 - r.charges, 1);
});

Deno.test("walkIC LEG: short call trades at 2.25× → STOP at that minute; NET waits for loss = credit", async () => {
  const days = new Map([["sc", [bar("2026-01-02", 200, 230)]], ["bc", [bar("2026-01-02", 90)]], ["sp", [bar("2026-01-02", 40)]], ["bp", [bar("2026-01-02", 10)]]]);
  const intra = () => Promise.resolve(new Map([
    ["sc", [{ t: "2026-01-02T10:00", o: 210, h: 215, l: 205, c: 212 }, { t: "2026-01-02T10:01", o: 220, h: 228, l: 219, c: 226 }]],
    ["bc", [{ t: "2026-01-02T10:01", o: 85, h: 86, l: 84, c: 85 }]], ["sp", [{ t: "2026-01-02T10:01", o: 45, h: 45, l: 44, c: 44 }]], ["bp", [{ t: "2026-01-02T10:01", o: 11, h: 11, l: 11, c: 11 }]]]));
  const leg = await walkIC(legs, days, "2026-01-01", { mode: "LEG", stopMult: 2.25, targetFrac: 0.65, exitDay: "2026-01-20", slip: 0 }, 65, intra);
  assertEquals(leg.reason, "STOP"); assertAlmostEquals(leg.exitValue, 225 - 85 + 44 - 11); // short call at its 225 stop
  const net = await walkIC(legs, days, "2026-01-01", { mode: "NET", stopMult: 2.25, targetFrac: 0.65, exitDay: "2026-01-20", slip: 0 }, 65, intra);
  assertEquals(net.reason, "TIME"); // value 200−90+40−10 = 140 < 2 × 120 → no stop; last day → TIME
});
