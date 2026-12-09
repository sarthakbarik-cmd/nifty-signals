import { callStatus, contractId, entryMessage, lotPnl, parseResearch, simulateCall, type Bar } from "../functions/_shared/research.ts";
import { eq, ok } from "./helpers.ts";

// The owner's real samples (7 Dec 2026).
const CALL = `F&O - Index Option | Research Call

Buy: BANKNIFTY (29 Dec 2026 CE 66500.00)

💰 Entry Price: ₹292.00 - ₹300.00
🎯 Target Price: ₹490.00
🛑 Stop Loss: ₹170.00
📈 Estimated Profit: 63.33% per lot`;
const BOOK1 = `Angel One Equity & FnO Research:
F&O - Index Option | Book Profit

📌 BANKNIFTY (29 Dec 2026 CE 67000.00)

💰 Closed at ₹245.00
📈 Potential Profit: 28.95%

You may exit based on your risk tolerance`;
const BOOK2 = `F&O - Index Option | Book Profit

📌 NIFTY (15 Dec 2026 CE 26300.00)

💰 Closed at ₹90.00
📈 Potential Profit: 7.14%

You may exit based on your risk tolerance`;

Deno.test("parses the research call sample", () => {
  eq(parseResearch(CALL), { kind: "CALL", side: "BUY", underlying: "BANKNIFTY", expiry: "2026-12-29", opt: "CE", strike: 66500,
    entry_lo: 292, entry_hi: 300, target: 490, sl: 170, est_pct: 63.33 });
});

Deno.test("parses both Book Profit samples (with and without the forward header)", () => {
  eq(parseResearch(BOOK1), { kind: "BOOK", underlying: "BANKNIFTY", expiry: "2026-12-29", opt: "CE", strike: 67000, price: 245, pct: 28.95 });
  eq(parseResearch(BOOK2), { kind: "BOOK", underlying: "NIFTY", expiry: "2026-12-15", opt: "CE", strike: 26300, price: 90, pct: 7.14 });
  // their % is measured from the top of the entry range: 245 / 1.2895 = 190, 90 / 1.0714 = 84
  eq(Math.round(245 / 1.2895 * 100) / 100, 190);
});

Deno.test("ignores equity / futures / unknown messages", () => {
  eq(parseResearch("F&O - Stock Future | Research Call\nBuy: RELIANCE (29 Dec 2026 FUT)").kind, "OTHER");
  eq(parseResearch("Equity | Research Call\nBuy: TCS").kind, "OTHER");
  eq(parseResearch("F&O - Index Option | Research Call\nBuy: BANKNIFTY (29 Dec 2026 CE 66500.00)").kind, "OTHER"); // no prices
  eq(contractId({ underlying: "NIFTY", expiry: "2026-12-15", opt: "CE", strike: 26300 }), "NIFTY|2026-12-15|CE|26300");
});

// -------- replay
const T = (d: string, hm: string) => `${d}T${hm}:00+05:30`;
const bar = (d: string, hm: string, o: number, h: number, l: number, c: number): Bar => ({ t: T(d, hm), o, h, l, c });
const D = "2026-12-08";
const base = { posted_at: `${D}T10:03:20+05:30`, entry_lo: 292, entry_hi: 300, target: 490, sl: 170, expiry: "2026-12-29", lot: 30 };
const late = new Date("2026-12-31T12:00:00Z");

Deno.test("fill waits for the minute after the message and allows up to +5%", () => {
  const bars = [bar(D, "10:03", 290, 291, 289, 290), bar(D, "10:04", 312, 314, 311, 313), bar(D, "10:05", 316, 320, 316, 318)];
  const s = simulateCall(base, bars, new Date(`${D}T10:06:00+05:30`));
  eq(s.entry, "FILLED");
  eq(s.fill, { at: T(D, "10:04"), price: 312, slip_pct: 4, below_range: false }); // 10:03 bar (before the message) ignored
});

Deno.test("no fill within 30 minutes = NOT_FILLED; still waiting inside the window", () => {
  const bars = Array.from({ length: 40 }, (_, k) => { const m = 4 + k; return bar(D, `${10 + Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`, 330, 335, 320, 330); });
  eq(simulateCall(base, bars, new Date(`${D}T10:20:00+05:30`)).entry, "WAITING");
  const s = simulateCall(base, bars, new Date(`${D}T10:40:00+05:30`));
  eq(s.entry, "NOT_FILLED"); eq(callStatus(s), "NOT_FILLED");
});

Deno.test("target, SL, book profit and intraday variants", () => {
  const bars = [
    bar(D, "10:04", 298, 301, 296, 300), // fill at 298
    bar(D, "11:00", 330, 360, 325, 355),
    bar(D, "15:15", 380, 382, 379, 381),
    bar("2026-12-09", "09:15", 400, 495, 398, 480), // target next day
  ];
  const s = simulateCall({ ...base, book_at: `${D}T10:30:10+05:30` }, bars, late);
  eq(s.fill!.price, 298);
  eq(s.a!.status, "BOOKED"); eq(s.a!.exit_price, 329.5); // next bar open − ₹0.5 slippage
  eq(s.b!.status, "TARGET"); eq(s.b!.exit_price, 490);
  eq(s.c!.status, "TIME"); eq(s.c!.exit_price, 379.5);
  eq(s.b!.pnl_lot, lotPnl(298, 490, 30)); ok(s.b!.pnl_lot! < (490 - 298) * 30, "charges deducted");
  eq(s.mfe_pct, Math.round((495 / 298 - 1) * 10000) / 100);
  eq(callStatus(s), "CLOSED");
  ok(entryMessage({ underlying: "BANKNIFTY", expiry: "2026-12-29", opt: "CE", strike: 66500, entry_lo: 292, entry_hi: 300, target: 490, sl: 170 }, s).startsWith("📥 PAPER ENTRY · BANKNIFTY 29 Dec 66500 CE @ ₹298 · 10:04\n"));
});

Deno.test("conservative: target and SL in one minute = SL; gap below SL exits at the open", () => {
  const both = simulateCall(base, [bar(D, "10:04", 298, 300, 296, 298), bar(D, "10:05", 300, 495, 160, 300)], late);
  eq(both.b!.status, "SL"); eq(both.b!.exit_price, 169.5);
  const gap = simulateCall(base, [bar(D, "10:04", 298, 300, 296, 298), bar("2026-12-09", "09:15", 150, 155, 140, 150)], late);
  eq(gap.b!.status, "SL"); eq(gap.b!.exit_price, 149.5);
});

Deno.test("open until expiry, then exits at the expiry day's last close", () => {
  const bars = [bar(D, "10:04", 298, 300, 296, 298), bar("2026-12-29", "15:29", 250, 255, 240, 251)];
  const mid = simulateCall(base, bars, new Date("2026-12-20T06:00:00Z"));
  eq(mid.b!.status, "OPEN"); eq(callStatus(mid), "OPEN");
  const end = simulateCall(base, bars, late);
  eq(end.b!.status, "EXPIRY"); eq(end.b!.exit_price, 251);
});
