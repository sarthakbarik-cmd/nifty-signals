import { assertEquals } from "jsr:@std/assert@1";
import { net, type PathMin, twoSl } from "../functions/_shared/twosl.ts";
const t = { entry: 100, sl: 60, target: 220, R: 40, opt: 200 };
const p = (...r: [number, number, number, number, number, number][]): PathMin[] => r.map((x, i) => [`10:${String(i).padStart(2, "0")}`, ...x]);
const flat: [number, number, number, number, number, number] = [101, 99, 100, 201, 199, 200];
Deno.test("Nifty stop: priced at the minute's close, stress at its low", () => {
  const r = twoSl("CE", t, p(flat, [90, 59, 62, 190, 176, 180]), {})!;
  assertEquals([r.status, r.exit, r.pnl, r.stress], ["SL", "10:01", Math.round(net(201, 179)), Math.round(net(201, 175))]);
});
Deno.test("a one-minute spike doesn't trigger the cap, a close at the loss does; the emergency order does react to a spike", () => {
  const spike = p(flat, [100, 80, 90, 200, 140, 185], flat);
  assertEquals([twoSl("CE", t, spike, { cap: true })!.status, twoSl("CE", t, spike, { cap: true, emg: true })!.status], ["TIME", "EMERGENCY"]);
  assertEquals(Math.abs(twoSl("CE", t, spike, { emg: true })!.pnl + 3000) < 10, true);
  const r = twoSl("CE", t, p(flat, [100, 80, 85, 200, 165, 170], flat), { cap: true })!;
  assertEquals([r.status, r.exit], ["CAP", "10:01"]);
});
Deno.test("cost on the option works only after +1R, from the next minute; skip drops wide stops", () => {
  const dip = p(flat, [120, 99, 110, 205, 198, 200], [141, 110, 135, 215, 200, 201], [135, 110, 112, 210, 199, 200]);
  assertEquals([twoSl("CE", t, dip, { cost: true })!.status, twoSl("CE", t, dip, { cost: true })!.exit, twoSl("CE", t, dip, {})!.status], ["COST", "10:03", "TIME"]);
  assertEquals(twoSl("CE", { ...t, R: 51 }, dip, { skip: true }), null);
});
Deno.test("PE trail: stop moves 1R behind the best price from the next minute", () => {
  const r = twoSl("PE", { entry: 100, sl: 140, target: -20, R: 40, opt: 200 }, p(flat, [100, 50, 55, 230, 199, 228], [91, 55, 88, 225, 205, 206]), {})!;
  assertEquals([r.status, r.exit], ["TRAIL", "10:02"]);
});
