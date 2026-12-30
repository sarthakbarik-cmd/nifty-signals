import { assertEquals } from "jsr:@std/assert@1";
import { fboDay } from "../functions/_shared/fbo.ts";
const D = "2026-12-22", hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`, t = (m: number) => `${D}T${hm(m)}:00+05:30`;
const lv = { PDH: 100, R1: 110, PDL: 50, S1: 60 };
// `px` = close of each 5-min candle by its end minute; the 1-min open equals the last 5-min close.
function run(px: (e: number) => number, dir: (e: number) => number, touch = false, hi = (_: number) => 0) {
  const b = Array.from({ length: 75 }, (_, i) => { const e = 560 + i * 5, c = px(e); return { t: t(e - 5), o: c, h: Math.max(c, hi(e)), l: c, c }; });
  const one = Array.from({ length: 375 }, (_, i) => { const m = 555 + i, c = px(m - (m - 555) % 5); return { t: t(m), o: c, h: c, l: c, c }; });
  return fboDay(b, b.map((_, i) => i), { dir: b.map((_, i) => dir(560 + i * 5)), line: b.map(() => 120) }, lv, one, touch);
}
const up = (e: number) => e <= 600 ? 115 : e <= 630 ? 105 : 90;
Deno.test("failed up-break: PE at the first red Supertrend after the 15-min close back below both, out at 15:15", () => {
  const r = run(up, (e) => e < 660 ? 1 : -1)!;
  assertEquals([r.side, r.break_time, r.fail_time, r.entry_time, r.exit_time, r.status, r.entry, r.dist], ["PE", "09:30", "10:45", "11:00", "15:15", "TIME", 90, 30]);
  assertEquals(run(up, () => -1)!.entry_time, "10:45"); // already red: enter at the failure
  assertEquals(run(up, (e) => e < 660 || e >= 700 ? 1 : -1)!.exit_time, "11:40"); // Supertrend turns back
});
Deno.test("no trade: between the levels only, late break, cancelled failure, no Supertrend turn, after 14:30", () => {
  assertEquals(run((e) => e <= 600 ? 115 : 105, () => -1), null);
  assertEquals(run((e) => e <= 660 ? 90 : e <= 700 ? 115 : 90, () => -1), null);
  assertEquals(run((e) => e <= 600 ? 115 : e <= 645 ? 90 : 115, (e) => e < 675 ? 1 : -1), null);
  assertEquals(run(up, () => 1), null);
  assertEquals(run(up, (e) => e <= 870 ? 1 : -1), null);
});
Deno.test("mirror gives a CE; the touch version needs only a high beyond both", () => {
  const r = run((e) => e <= 600 ? 45 : 70, () => 1)!; assertEquals([r.side, r.fail_time], ["CE", "10:15"]);
  const poke = (e: number) => e === 565 ? 112 : 0;
  assertEquals(run(() => 90, () => -1, false, poke), null); assertEquals(run(() => 90, () => -1, true, poke)!.fail_time, "09:45");
});
