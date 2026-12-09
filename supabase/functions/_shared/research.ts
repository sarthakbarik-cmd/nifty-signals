// Research-call tracker (owner, 7 Dec 2026): paper-test the Angel One "F&O - Index Option" research calls before trusting real money.
// Pure: no I/O. The Oracle listener forwards the channel's messages; trader parses them here and replays 1-minute option candles.
//
// Owner's rules:
//  · Only index options ("F&O - Index Option | Research Call" / "| Book Profit"). The channel posts no SL-hit messages for these,
//    so stop-losses are detected from prices.
//  · Entry: the paper order must fill within 30 minutes of the call, at up to 5% above the top of the entry range; otherwise "not filled".
//  · Three ways to score each call:
//      A "follow every message": exit at Book Profit (next minute's open), else target / SL / expiry
//      B "original call only":   ignore Book Profit; target / SL / expiry
//      C "intraday only":        as B, but force-close at 15:15 on the fill day
//  · Conservative replay: the fill minute starts AFTER the message minute; target and SL in the same minute count as SL;
//    the fill minute can stop out but not hit the target; gaps fill at the minute's open.
import { legCharges } from "./practice.ts";

export const RESEARCH = { windowMin: 30, tol: 0.05, slippage: 0.5, intradayExit: "15:15" };
export const INDEX_UNDERLYINGS = ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "BANKEX"];

export interface RCall {
  kind: "CALL"; side: "BUY" | "SELL"; underlying: string; expiry: string; opt: "CE" | "PE"; strike: number;
  entry_lo: number; entry_hi: number; target: number; sl: number; est_pct: number | null;
}
export interface RBook { kind: "BOOK"; underlying: string; expiry: string; opt: "CE" | "PE"; strike: number; price: number; pct: number | null }
export type RParsed = RCall | RBook | { kind: "OTHER"; why: string };

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
const num = (s: string | undefined) => (s == null ? NaN : Number(s.replace(/,/g, "")));
const money = (text: string, label: RegExp) => { const m = text.match(new RegExp(label.source + String.raw`[^\d₹]*₹?\s*([\d,]+(?:\.\d+)?)`, "i")); return m ? num(m[1]) : NaN; };

/** "BANKNIFTY (29 Dec 2026 CE 66500.00)" → contract parts. */
function contract(text: string) {
  const m = text.match(/\b([A-Z]{4,12})\s*\(\s*(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})\s+(CE|PE)\s+([\d,]+(?:\.\d+)?)\s*\)/);
  if (!m) return null;
  const mon = MONTHS[m[3].toLowerCase()];
  if (!mon) return null;
  return { underlying: m[1].toUpperCase(), expiry: `${m[4]}-${mon}-${m[2].padStart(2, "0")}`, opt: m[5] as "CE" | "PE", strike: num(m[6]) };
}

export function parseResearch(text: string): RParsed {
  const t = (text ?? "").replace(/\r/g, "");
  const head = t.match(/F&O\s*-\s*Index Option\s*\|\s*([A-Za-z ]+)/i);
  if (!head) return { kind: "OTHER", why: "not an index option message" };
  const type = head[1].trim().toLowerCase();
  const c = contract(t);
  if (!c) return { kind: "OTHER", why: "contract not recognised" };
  if (!INDEX_UNDERLYINGS.includes(c.underlying)) return { kind: "OTHER", why: `unknown index ${c.underlying}` };
  if (type.startsWith("research call")) {
    const side = t.match(/\b(Buy|Sell)\s*:/i)?.[1].toUpperCase() as "BUY" | "SELL" | undefined;
    const range = t.match(/Entry Price[^\d₹]*₹?\s*([\d,]+(?:\.\d+)?)\s*(?:-|–|to)\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
    const single = money(t, /Entry Price/);
    const lo = range ? num(range[1]) : single, hi = range ? num(range[2]) : single;
    const target = money(t, /Target Price/), sl = money(t, /Stop Loss/);
    const est = t.match(/Estimated Profit[^\d-]*(-?[\d.]+)\s*%/i);
    if (!side) return { kind: "OTHER", why: "no Buy/Sell" };
    if (![lo, hi, target, sl].every((x) => Number.isFinite(x) && x > 0)) return { kind: "OTHER", why: "entry / target / stop-loss missing" };
    return { kind: "CALL", side, ...c, entry_lo: Math.min(lo, hi), entry_hi: Math.max(lo, hi), target, sl, est_pct: est ? Number(est[1]) : null };
  }
  if (type.startsWith("book profit")) {
    const price = money(t, /Closed at/);
    const pct = t.match(/Potential Profit[^\d-]*(-?[\d.]+)\s*%/i);
    if (!Number.isFinite(price)) return { kind: "OTHER", why: "Book Profit without a price" };
    return { kind: "BOOK", ...c, price, pct: pct ? Number(pct[1]) : null };
  }
  return { kind: "OTHER", why: `unhandled type "${head[1].trim()}"` };
}

/** Contract identity used to link Book Profit messages to their call. */
export const contractId = (x: { underlying: string; expiry: string; opt: string; strike: number }) => `${x.underlying}|${x.expiry}|${x.opt}|${x.strike}`;

// --------------------------------------------------------------------------- paper replay
export interface Bar { t: string; o: number; h: number; l: number; c: number }
export interface VarResult { status: "OPEN" | "TARGET" | "SL" | "BOOKED" | "EXPIRY" | "TIME"; exit_price: number | null; exit_at: string | null; pnl_lot: number | null; pct: number | null }
export interface Sim {
  entry: "WAITING" | "FILLED" | "NOT_FILLED";
  fill: { at: string; price: number; slip_pct: number; below_range: boolean } | null;
  a: VarResult | null; b: VarResult | null; c: VarResult | null;
  mfe_pct: number | null; mae_pct: number | null; // best / worst move after the fill while B was open (% of fill)
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const ms = (s: string) => Date.parse(s);
const istHm = (s: string) => { const d = new Date(ms(s) + 330 * 60_000); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
const istDate = (s: string) => new Date(ms(s) + 330 * 60_000).toISOString().slice(0, 10);

/** Net ₹ for one lot: (exit − entry) × lot, minus real Upstox charges for both legs. */
export function lotPnl(fill: number, exit: number, lot: number) {
  return Math.round((exit - fill) * lot - legCharges(fill * lot, "BUY").total - legCharges(exit * lot, "SELL").total);
}

/**
 * Replays the call over 1-minute candles (any number of days, oldest first).
 * `now` decides what is still WAITING / OPEN; `complete` = the expiry day's candles are final (expiry exit allowed).
 */
export function simulateCall(
  call: { posted_at: string; entry_lo: number; entry_hi: number; target: number; sl: number; expiry: string; lot: number; book_at?: string | null },
  bars: Bar[], now: Date, cfg = RESEARCH,
): Sim {
  const after = Math.floor(ms(call.posted_at) / 60_000) * 60_000 + 60_000; // first minute that starts after the message
  const deadline = ms(call.posted_at) + cfg.windowMin * 60_000;
  const limit = r2(call.entry_hi * (1 + cfg.tol));
  const xs = bars.filter((b) => ms(b.t) >= after).sort((p, q) => ms(p.t) - ms(q.t));
  const sim: Sim = { entry: "WAITING", fill: null, a: null, b: null, c: null, mfe_pct: null, mae_pct: null };

  let i = 0;
  for (; i < xs.length && ms(xs[i].t) < deadline; i++) {
    const b = xs[i];
    if (b.l <= limit) {
      const price = r2(Math.min(b.o, limit));
      sim.fill = { at: b.t, price, slip_pct: r2((price / call.entry_hi - 1) * 100), below_range: price < call.entry_lo };
      sim.entry = "FILLED";
      break;
    }
  }
  if (!sim.fill) { sim.entry = now.getTime() >= deadline ? "NOT_FILLED" : "WAITING"; return sim; }

  const fill = sim.fill.price, fillDay = istDate(sim.fill.at);
  const lastExpiryBar = [...xs].reverse().find((b) => istDate(b.t) === call.expiry);
  const expiryDone = now.getTime() > Date.parse(`${call.expiry}T15:35:00+05:30`);
  const done = (status: VarResult["status"], price: number, at: string): VarResult =>
    ({ status, exit_price: r2(price), exit_at: at, pnl_lot: lotPnl(fill, r2(price), call.lot), pct: r2((price / fill - 1) * 100) });
  const open: VarResult = { status: "OPEN", exit_price: null, exit_at: null, pnl_lot: null, pct: null };

  const run = (mode: "A" | "B" | "C"): VarResult => {
    const bookMs = mode === "A" && call.book_at ? ms(call.book_at) : null;
    let hi = fill, lo = fill;
    for (let k = i; k < xs.length; k++) {
      const b = xs[k], first = k === i;
      if (bookMs != null && ms(b.t) >= Math.floor(bookMs / 60_000) * 60_000 + 60_000) return done("BOOKED", b.o - cfg.slippage, b.t);
      if (mode === "C" && (istDate(b.t) > fillDay || istHm(b.t) >= cfg.intradayExit)) return done("TIME", b.o - cfg.slippage, b.t);
      if (istDate(b.t) > call.expiry) break;
      if (mode === "B") { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); sim.mfe_pct = r2((hi / fill - 1) * 100); sim.mae_pct = r2((lo / fill - 1) * 100); }
      if (!first && b.o <= call.sl) return done("SL", b.o - cfg.slippage, b.t);
      if (b.l <= call.sl) return done("SL", call.sl - cfg.slippage, b.t);
      if (!first && b.o >= call.target) return done("TARGET", b.o, b.t);
      if (!first && b.h >= call.target) return done("TARGET", call.target, b.t);
    }
    if (expiryDone && lastExpiryBar) return done("EXPIRY", lastExpiryBar.c, lastExpiryBar.t);
    return open;
  };
  sim.a = run("A"); sim.b = run("B"); sim.c = run("C");
  return sim;
}

/** Overall row status for the list / tracking loop. */
export function callStatus(sim: Sim): "WAITING" | "NOT_FILLED" | "OPEN" | "CLOSED" {
  if (sim.entry !== "FILLED") return sim.entry;
  return [sim.a, sim.b, sim.c].some((v) => v?.status === "OPEN") ? "OPEN" : "CLOSED";
}

export function entryMessage(c: { underlying: string; expiry: string; opt: string; strike: number; entry_lo: number; entry_hi: number; target: number; sl: number }, sim: Sim) {
  const d = new Date(c.expiry + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
  const f = sim.fill!;
  // Layout 9 Dec 2026: the first line says everything.
  return `📥 PAPER ENTRY · ${c.underlying} ${d} ${c.strike} ${c.opt} @ ₹${f.price} · ${istHm(f.at)}\n` +
    `Range ₹${c.entry_lo}–${c.entry_hi}${f.slip_pct > 0 ? ` (paid +${f.slip_pct}%)` : f.below_range ? " (below range)" : ""} · Target ₹${c.target} · SL ₹${c.sl}\n` +
    `Research call · paper only, no real order`;
}
