import { assertEquals } from "jsr:@std/assert";
import { buildTrades, isFo, mcxTrades, mcxUnits } from "../functions/_shared/protect.ts";

Deno.test("mcx units per lot", () => {
  assertEquals(mcxUnits("CRUDEOIL26DEC7800CE"), 100);
  assertEquals(mcxUnits("CRUDEOILM26DEC7800CE"), 10);
  assertEquals(mcxUnits("NATURALGAS26DEC335CE"), 1250);
  assertEquals(mcxUnits("NATGASMINI26DEC335CE"), 250);
  assertEquals(mcxUnits("GOLD26DEC"), null);
});

Deno.test("mcx fills → trades in units, order time, NSE ignored", () => {
  const raw = [
    { instrument_token: "MCX_FO|585921", trading_symbol: "CRUDEOIL26DEC7800CE", transaction_type: "SELL", quantity: 1, average_price: 112.6, order_timestamp: "2026-12-10 20:26:00", exchange_timestamp: "2026-12-11 01:56:00" },
    { instrument_token: "MCX_FO|585921", trading_symbol: "CRUDEOIL26DEC7800CE", transaction_type: "SELL", quantity: 1, average_price: 112.6, order_timestamp: "2026-12-10 20:26:00", exchange_timestamp: "2026-12-11 01:56:00" },
    { instrument_token: "MCX_FO|585921", trading_symbol: "CRUDEOIL26DEC7800CE", transaction_type: "BUY", quantity: 2, average_price: 107.3, order_timestamp: "2026-12-10 19:54:26", exchange_timestamp: "2026-12-11 01:24:24" },
    { instrument_token: "NSE_FO|52816", trading_symbol: "NIFTY26D1525950CE", transaction_type: "BUY", quantity: 65, average_price: 202.65, order_timestamp: "2026-12-10 15:03:44" },
  ];
  const t = mcxTrades(raw);
  assertEquals(t.length, 1);
  assertEquals(t[0].qty, 200);
  assertEquals(t[0].lots, 2);
  assertEquals(t[0].pnl, 1060);
  assertEquals(t[0].entry_at, "2026-12-10 19:54:26");
  assertEquals(t[0].status, "CLOSED");
});

Deno.test("buildTrades default still ignores MCX", () => {
  const f = [{ instrument_token: "MCX_FO|1", transaction_type: "BUY", quantity: 1, price: 10, time: "a" }];
  assertEquals(buildTrades(f).length, 0);
  assertEquals(isFo("MCX_FO|1"), false);
});
