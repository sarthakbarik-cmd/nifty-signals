import { exitPlan, fixFillTime } from "../../oracle/executor.ts";
import { eq } from "./helpers.ts";

const P = (k: string, q: number, product: string) => ({ instrument_token: k, quantity: q, product });

Deno.test("exit plan: known product → own orders; Scalper (SCP) or unknown → Upstox exit-all; exit-everything → exit-all", () => {
  const pos = [P("NSE_FO|1", 75, "I"), P("NSE_FO|2", 195, "SCP"), P("BSE_FO|3", 20, "D"), P("NSE_FO|4", 0, "I"), P("NSE_EQ|5", 10, "D")];
  eq(exitPlan(pos, ["NSE_FO|1"], false), { mode: "orders", segments: [], unknown: [] });
  eq(exitPlan(pos, ["NSE_FO|2"], false), { mode: "exit_all", segments: ["NSE_FO"], unknown: ["SCP"] });
  eq(exitPlan([P("NSE_FO|9", 75, undefined as unknown as string)], ["NSE_FO|9"], false).mode, "exit_all");
  eq(exitPlan(pos, ["NSE_FO|1", "NSE_FO|2", "BSE_FO|3"], true), { mode: "exit_all", segments: ["BSE_FO", "NSE_FO"], unknown: ["SCP"] });
});

Deno.test("fill times: a time in the future (5½ h shifted) is pulled back; normal times stay", () => {
  eq(fixFillTime("2026-12-02 14:56:44", "2026-12-02 09:30:00"), "2026-12-02 09:26:44");
  eq(fixFillTime("2026-12-02 09:26:44", "2026-12-02 09:30:00"), "2026-12-02 09:26:44");
  eq(fixFillTime("02-Dec-2026 09:26:44", "2026-12-02 09:30:00"), "02-Dec-2026 09:26:44");
  eq(fixFillTime(undefined, "2026-12-02 09:30:00"), undefined);
});
