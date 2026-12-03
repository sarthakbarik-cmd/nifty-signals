import { dayLevels, openingRange, planV2, simulateHold, simulateV2, V2_DEFAULTS } from "../functions/_shared/trv2.ts";
import { eq, ok } from "./helpers.ts";

const LV = { P: 25650, BC: 25640, TC: 25660, R1: 25720, R2: 25790, S1: 25580, S2: 25510, PDH: 25700, PDL: 25600, PDC: 25630, cpr_width: 20,
  no_trade: { cpr_low: 25640, cpr_high: 25660, pdc_band: 20, pdc_low: 25610, pdc_high: 25650 } };
const L = dayLevels(LV, 25690, 25615);
const m = (hm: string, o: number, h: number, l: number, c: number) => ({ t: `2026-12-02T${hm}:00+05:30`, o, h, l, c });

Deno.test("plan: stop beyond nearest level behind (≥10 pts), target at next level ahead, skips", () => {
  // short at 25,623: behind (above) → OR-L 25,615? no, above: PDC 25,630 → SL 25,635 (12 pts); ahead below: PDL 25,600 → target 25,605 (18 pts ≥ 1.2×12)
  ok(String(planV2("PE", 25623, { h: 25640, l: 25618 }, L)).startsWith("no room: OR-L")); // OR-L 25,615 right ahead blocks it
  const p = planV2("PE", 25623, { h: 25640, l: 25618 }, dayLevels(LV, null, null)) as any;
  eq([p.sl, p.target, p.slName, p.tgName], [25635, 25605, "PDC", "PDL"]);
  // long at 25,662: behind TC 25,660 too close (−3) → P 25,650 → 25,645 (17 pts); ahead OR-H 25,690 → 25,685 (23 ≥ 20.4)
  const q = planV2("CE", 25662, { h: 25661, l: 25640 }, L) as any;
  eq([q.sl, q.target, q.slName, q.tgName], [25645, 25685, "P", "OR-H"]);
  ok(String(planV2("CE", 25675, { h: 25674, l: 25600 }, L)).startsWith("no room")); // OR-H 25,690 → 10 pts vs 1.2×20
  ok(String(planV2("CE", 25770, { h: 25768, l: 25700 }, dayLevels(LV, null, null))).startsWith("SL too wide"));
});

Deno.test("simulate: target, stop, breakeven and the 30-minute exit", () => {
  const plan = { sl: 25635, target: 25605, R: 12, slName: "PDC", tgName: "PDL" };
  const day = [m("10:00", 25630, 25632, 25622, 25624), m("10:01", 25624, 25626, 25604, 25606)];
  eq(simulateV2("PE", 25623, plan, day, "10:00", "10:15")?.status, "TARGET");
  const be = [m("10:00", 25630, 25632, 25622, 25624), m("10:01", 25624, 25625, 25613, 25615), m("10:02", 25615, 25624, 25614, 25623)];
  eq(simulateV2("PE", 25623, plan, be, "10:00", "10:15")?.status, "BE"); // halfway 25,614 reached → stop at entry
  eq(simulateV2("PE", 25623, plan, be, "10:00", "10:15", { ...V2_DEFAULTS, breakeven: false })?.status, "TIME");
  const slow = Array.from({ length: 40 }, (_, i) => m(`10:${String(i).padStart(2, "0")}`, 25625, 25628, 25620, 25624));
  const t = simulateV2("PE", 25623, plan, slow, "10:00", "10:15")!;
  eq([t.status, t.entry, t.exit], ["TIME", "10:00", "10:30"]);
  eq(simulateV2("PE", 25600, plan, slow, "10:00", "10:15"), null); // never triggered
});

Deno.test("option A: current stop/target with time exit and trailing stop", () => {
  const plan = { sl: 25650, target: 25570, R: 20 }; // short at 25,610
  const run = Array.from({ length: 100 }, (_, i) => { const h = Math.floor(i / 60) + 10, mm = i % 60;
    return m(`${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`, 25612, 25615, 25605, 25611); });
  const t = simulateHold("PE", 25610, plan, run, "10:00", "10:15", { hold: 60, trail: false })!;
  eq([t.status, t.exit, t.price], ["TIME", "11:00", 25612]);
  // falls 25 (> 1R) then bounces to 25,610 → trail stop at 25,585+20 = 25,605 hit
  const tr = [m("10:00", 25612, 25612, 25609, 25609), m("10:01", 25609, 25609, 25585, 25590), m("10:02", 25590, 25610, 25588, 25608)];
  const x = simulateHold("PE", 25610, plan, tr, "10:00", "10:15", { hold: null, trail: true })!;
  eq([x.status, x.exit, x.price], ["TRAIL", "10:02", 25605]);
  eq(simulateHold("PE", 25610, plan, tr, "10:00", "10:15", { hold: null, trail: false })?.status, "TIME");
});

Deno.test("opening range", () => {
  eq(openingRange([m("09:15", 1, 10, 2, 5), m("09:29", 5, 12, 4, 6), m("09:30", 6, 99, 0, 6)]), { h: 12, l: 2 });
});
