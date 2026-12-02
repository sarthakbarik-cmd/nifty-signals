// nifty-guard executor — runs on the Oracle server (fixed IP 130.210.3.221). Level-2 auto-protect "hands".
// Supabase (`trader` function) decides; this program only carries out:
//   Upstox: read positions · cancel pending F&O orders · EXIT existing F&O positions (never opens one)
//   Dhan:   read positions · set the day's P&L Exit (loss / profit / kill switch)
// It only makes OUTGOING HTTPS calls. Identity (random id + secret) is created on first start and stays on this server;
// the owner pairs it from the dashboard by matching the 6-character code.
const VERSION = "1.3.1";
const FN = "https://ukqwwlxerebcnhpqhmkm.supabase.co/functions/v1/trader";
const STATE_DIR = Deno.env.get("NG_STATE") ?? "/var/lib/nifty-guard";
const UPSTOX = "https://api.upstox.com";
const DHAN = "https://api.dhan.co/v2";

type Json = Record<string, any>;
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

async function identity(): Promise<{ id: string; secret: string; code: string }> {
  const f = `${STATE_DIR}/identity.json`;
  try { return JSON.parse(await Deno.readTextFile(f)); } catch { /* first start */ }
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const rnd = crypto.getRandomValues(new Uint8Array(6));
  const id = { id: crypto.randomUUID(), secret: hex(crypto.getRandomValues(new Uint8Array(32))), code: [...rnd].map((x) => alphabet[x % alphabet.length]).join("") };
  await Deno.mkdir(STATE_DIR, { recursive: true });
  await Deno.writeTextFile(f, JSON.stringify(id), { mode: 0o600 });
  return id;
}

async function post(body: Json): Promise<Json> {
  const r = await fetch(FN, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  const t = await r.text();
  let j: Json = {};
  try { j = JSON.parse(t); } catch { /* not JSON */ }
  if (!r.ok) throw new Error(`trader ${r.status}: ${j.error ?? t.slice(0, 160)}`);
  return j;
}

async function publicIp(): Promise<string> {
  try { return (await (await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(5000) })).text()).trim(); } catch { return ""; }
}

// ---------------------------------------------------------------- Upstox
async function up(token: string, path: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Json> {
  const r = await fetch(UPSTOX + path, { ...init, headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
  const t = await r.text();
  if (!r.ok) throw new Error(`Upstox ${r.status} ${path.split("?")[0]}: ${t.slice(0, 200)}`);
  return JSON.parse(t);
}
const isFo = (k: string) => k.startsWith("NSE_FO|") || k.startsWith("BSE_FO|");
const tick = (p: number) => Math.max(0.05, Math.round(p * 20) / 20);
let fills: Json[] = [], fillSig = "", fillAt = 0; // today's Upstox fills (for the trade count)
const lastExit = new Map<string, number>(); // instrument → time of our last exit attempt (avoid stacking orders)

async function upstoxCancelFo(token: string, keys?: Set<string>, keepOwnExits = false) {
  const orders = ((await up(token, "/v2/order/retrieve-all")).data ?? []) as Json[];
  const open = orders.filter((o) => isFo(String(o.instrument_token)) && ["open", "trigger pending", "put order req received", "validation pending", "modify pending", "open pending"].includes(String(o.status).toLowerCase())
    && (!keys || keys.has(String(o.instrument_token))) && !(keepOwnExits && o.tag === "nifty-guard-exit"));
  for (const o of open) {
    try { await up(token, `/v2/order/cancel?order_id=${encodeURIComponent(o.order_id)}`, { method: "DELETE" }); } catch (e) { log("cancel failed", o.order_id, (e as Error).message); }
  }
  return open.length;
}

// 1.3.0 (2 Dec 2026): positions from Upstox's Scalper screen carry product "SCP", which the order API rejects ("product is invalid").
// An exit must never guess a product (a wrong one could OPEN a new position), so for any product we don't know — and for
// exit-everything (loss cap / floor) — we use Upstox's own "Exit all positions" call, which closes with MARKET orders whatever the product.
export const KNOWN_PRODUCTS = new Set(["I", "D", "MTF", "CO"]);
/** How to exit: own orders per position (known products) or Upstox's exit-all for the segments involved. */
export function exitPlan(positions: Json[], keys: string[], all: boolean): { mode: "orders" | "exit_all"; segments: string[]; unknown: string[] } {
  const open = positions.filter((p) => isFo(String(p.instrument_token)) && Number(p.quantity) !== 0);
  const targets = open.filter((p) => keys.includes(String(p.instrument_token)));
  const unknown = targets.filter((p) => !KNOWN_PRODUCTS.has(String(p.product ?? ""))).map((p) => String(p.product ?? "none"));
  const segs = (list: Json[]) => [...new Set(list.map((p) => String(p.instrument_token).split("|")[0]))].sort();
  if (all) return { mode: "exit_all", segments: segs(open), unknown };
  if (unknown.length) return { mode: "exit_all", segments: segs(targets), unknown };
  return { mode: "orders", segments: [], unknown };
}
/** Upstox "Exit all positions" for one F&O segment (MARKET orders, auto-sliced, any product). */
async function upstoxExitAllSegment(token: string, segment: string): Promise<string> {
  try {
    // 1.3.1: Upstox can take >10 s to answer exit-all (2 Dec 10:03: the exit filled, the reply timed out → false "failed" alarm)
    const r = await up(token, `/v2/order/positions/exit?segment=${encodeURIComponent(segment)}`, { method: "POST", body: "{}" }, 30_000);
    const n = (r.data?.order_ids ?? []).length, errs = (r.errors ?? []) as Json[];
    if (r.status === "error" || (errs.length && !n)) throw new Error(`exit-all ${segment}: ${JSON.stringify(errs).slice(0, 160)}`);
    return `${segment} exit-all: ${n} market order(s)${errs.length ? `, ${errs.length} error(s): ${JSON.stringify(errs).slice(0, 120)}` : ""}`;
  } catch (e) {
    if (/UDAPI1111/.test((e as Error).message)) return `${segment}: nothing open`;
    throw e;
  }
}
/** Upstox fill times are sometimes 5½ h ahead (IST shifted twice): a fill can't be in the future, so pull such times back. */
export function fixFillTime(ts: string | undefined, nowIst: string): string | undefined {
  if (!ts || !/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(ts)) return ts;
  const t = ts.replace("T", " ").slice(0, 19);
  if (t <= nowIst) return t;
  const d = new Date(Date.parse(t.replace(" ", "T") + "Z") - 330 * 60_000).toISOString();
  return `${d.slice(0, 10)} ${d.slice(11, 19)}`;
}
const istNow = () => { const d = new Date(Date.now() + 330 * 60_000 + 60_000).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 19)}`; };

/** Exit F&O positions: own marketable LIMIT orders for known products, Upstox's exit-all otherwise / for exit-everything. */
async function upstoxExit(token: string, positions: Json[], keys: string[], all = false) {
  const now = Date.now();
  const targets = positions.filter((p) => keys.includes(String(p.instrument_token)) && Number(p.quantity) !== 0 && now - (lastExit.get(String(p.instrument_token)) ?? 0) > 20_000);
  if (!targets.length) return "nothing to exit (or exit already in progress)";
  await upstoxCancelFo(token, new Set(targets.map((p) => String(p.instrument_token))));
  const plan = exitPlan(positions, keys, all);
  if (plan.mode === "exit_all") {
    for (const p of positions) if (isFo(String(p.instrument_token)) && Number(p.quantity) !== 0) lastExit.set(String(p.instrument_token), now);
    const out: string[] = [];
    try {
      for (const seg of plan.segments) out.push(await upstoxExitAllSegment(token, seg));
      return `${plan.unknown.length ? `product ${[...new Set(plan.unknown)].join("/")} → ` : ""}${out.join("; ")}`;
    } catch (e) {
      // no clear answer from Upstox: look at the positions before calling it a failure
      try {
        await sleep(2_000);
        const now2 = ((await up(token, "/v2/portfolio/short-term-positions")).data ?? []) as Json[];
        const stillOpen = now2.filter((p) => keys.includes(String(p.instrument_token)) && Number(p.quantity) !== 0);
        if (!stillOpen.length) return `exit-all reply unclear (${(e as Error).message.slice(0, 80)}) — positions checked: closed`;
      } catch { /* fall through */ }
      // exit-all failed: fall back to our own orders, but only where the product is known (never guess one)
      const known = targets.filter((p) => KNOWN_PRODUCTS.has(String(p.product ?? "")));
      if (!known.length) throw e;
      out.push(`exit-all failed (${(e as Error).message.slice(0, 120)}), own orders instead`);
      return `${out.join("; ")}; ${await placeExits(token, known)}`;
    }
  }
  return placeExits(token, targets);
}
async function placeExits(token: string, targets: Json[]) {
  const now = Date.now(), done: string[] = [];
  for (const p of targets) {
    const qty = Math.abs(Number(p.quantity)), sell = Number(p.quantity) > 0, ltp = Number(p.last_price) || 0;
    const price = tick(sell ? ltp * 0.95 : ltp * 1.05); // marketable limit, within exchange price bands
    const body = { quantity: qty, product: p.product, validity: "DAY", price, tag: "nifty-guard-exit", instrument_token: p.instrument_token,
      order_type: "LIMIT", transaction_type: sell ? "SELL" : "BUY", disclosed_quantity: 0, trigger_price: 0, is_amo: false, slice: true };
    lastExit.set(String(p.instrument_token), now);
    await up(token, "/v3/order/place", { method: "POST", body: JSON.stringify(body) });
    done.push(`${p.trading_symbol ?? p.instrument_token} ${sell ? "SELL" : "BUY"} ${qty} @ ${price}`);
  }
  return done.join("; ");
}

// ---------------------------------------------------------------- Dhan
async function dhan(token: string, path: string, init: RequestInit = {}): Promise<Json> {
  const r = await fetch(DHAN + path, { ...init, headers: { Accept: "application/json", "Content-Type": "application/json", "access-token": token }, signal: AbortSignal.timeout(10_000) });
  const t = await r.text();
  if (!r.ok) throw new Error(`Dhan ${r.status} ${path}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : {};
}

const isDhanFo = (p: Json) => p.exchangeSegment === "NSE_FNO" || p.exchangeSegment === "BSE_FNO";
const dhanExitAt = new Map<string, number>();

/** Cancel pending Dhan F&O orders (our own exit orders are kept). */
async function dhanCancelFo(token: string) {
  const d = await dhan(token, "/orders");
  const open = ((Array.isArray(d) ? d : d.data ?? []) as Json[]).filter((o) => ["NSE_FNO", "BSE_FNO"].includes(String(o.exchangeSegment)) &&
    ["PENDING", "TRANSIT", "PART_TRADED"].includes(String(o.orderStatus).toUpperCase()) && o.correlationId !== "nifty-guard-exit");
  for (const o of open) {
    try { await dhan(token, `/orders/${encodeURIComponent(o.orderId)}`, { method: "DELETE" }); } catch (e) { log("dhan cancel failed", o.orderId, (e as Error).message); }
  }
  return open.length;
}

/** Exit every open Dhan F&O position with a MARKET order (same product), 20 s cooldown per contract. */
async function dhanExitAll(token: string, client: string, positions: Json[]) {
  const now = Date.now();
  const targets = positions.filter((p) => isDhanFo(p) && Number(p.netQty) !== 0 && now - (dhanExitAt.get(String(p.securityId)) ?? 0) > 20_000);
  if (!targets.length) return "nothing to exit (or exit already in progress)";
  const done: string[] = [];
  for (const p of targets) {
    const qty = Math.abs(Number(p.netQty)), sell = Number(p.netQty) > 0;
    const body = { dhanClientId: client, correlationId: "nifty-guard-exit", transactionType: sell ? "SELL" : "BUY", exchangeSegment: p.exchangeSegment,
      productType: p.productType, orderType: "MARKET", validity: "DAY", securityId: String(p.securityId), quantity: qty,
      disclosedQuantity: 0, price: 0, triggerPrice: 0, afterMarketOrder: false };
    dhanExitAt.set(String(p.securityId), now);
    // above the exchange freeze quantity the order must be sliced
    await dhan(token, qty > 500 ? "/orders/slicing" : "/orders", { method: "POST", body: JSON.stringify(body) });
    done.push(`${p.tradingSymbol ?? p.securityId} ${sell ? "SELL" : "BUY"} ${qty}`);
  }
  return done.join("; ");
}

// ---------------------------------------------------------------- main loop
async function main() {
  const me = await identity();
  const ip = await publicIp();
  log(`nifty-guard executor ${VERSION} · id ${me.id} · PAIRING CODE ${me.code} · ip ${ip}`);
  // pair
  for (;;) {
    try {
      const r = await post({ action: "exec_hello", id: me.id, secret_sha: await sha256(me.secret), code: me.code, ip, version: VERSION });
      if (r.status === "paired") break;
      log(`waiting for approval on the dashboard (code ${me.code}) — status ${r.status}`);
    } catch (e) { log("hello failed:", (e as Error).message); }
    await sleep(15_000);
  }
  log("paired ✔");
  let results: Json[] = [];
  let tokens: Json = {};
  for (;;) {
    let interval = 5_000;
    try {
      const body: Json = { action: "exec_sync", id: me.id, secret: me.secret, results };
      let upPositions: Json[] = [];
      if (tokens.upstox) {
        try { upPositions = ((await up(tokens.upstox, "/v2/portfolio/short-term-positions")).data ?? []) as Json[];
          body.upstox_positions = upPositions.map((p) => ({ instrument_token: p.instrument_token, quantity: p.quantity, pnl: p.pnl, unrealised: p.unrealised, realised: p.realised }));
          // today's fills (read-only), re-read only when positions change or once a minute — the server counts trades from them
          const sig = upPositions.map((p) => `${p.instrument_token}:${p.quantity}`).sort().join(",");
          if (sig !== fillSig || Date.now() - fillAt > 60_000) {
            try {
              fills = (((await up(tokens.upstox, "/v2/order/trades/get-trades-for-day")).data ?? []) as Json[]).map((f) => ({ instrument_token: f.instrument_token,
                transaction_type: f.transaction_type, quantity: f.quantity, time: fixFillTime(f.exchange_timestamp ?? f.order_timestamp, istNow()), price: f.average_price,
                symbol: f.trading_symbol }));
              fillSig = sig; fillAt = Date.now();
            } catch (e) { log("fills failed", (e as Error).message); }
          }
          body.upstox_fills = fills;
        } catch (e) { body.upstox_error = (e as Error).message; }
      }
      let dhPositions: Json[] = [];
      if (tokens.dhan) {
        try { const d = await dhan(tokens.dhan.token, "/positions");
          dhPositions = (Array.isArray(d) ? d : d.data ?? []) as Json[];
          body.dhan_positions = dhPositions.map((p: Json) => ({ realizedProfit: p.realizedProfit, unrealizedProfit: p.unrealizedProfit, netQty: p.netQty,
            exchangeSegment: p.exchangeSegment, securityId: p.securityId }));
        } catch (e) { body.dhan_error = (e as Error).message; }
      }
      const res = await post(body);
      results = [];
      tokens = res.tokens ?? {};
      interval = Number(res.interval_ms ?? 5_000);
      for (const a of (res.actions?.upstox ?? []) as Json[]) {
        try {
          const keys = a.type === "EXIT_ALL" ? upPositions.filter((p) => isFo(String(p.instrument_token)) && Number(p.quantity) !== 0).map((p) => String(p.instrument_token)) : a.keys as string[];
          // loss limit / floor: cancel EVERY pending F&O order first, so no entry order can open a new position
          const cancelled = a.type === "EXIT_ALL" ? await upstoxCancelFo(tokens.upstox, undefined, true) : 0;
          const detail = `${cancelled ? `cancelled ${cancelled} pending F&O order(s); ` : ""}${await upstoxExit(tokens.upstox, upPositions, keys, a.type === "EXIT_ALL")}`;
          results.push({ broker: "upstox", type: a.type, ok: true, detail });
          log("upstox", a.type, detail);
        } catch (e) { results.push({ broker: "upstox", type: a.type, ok: false, detail: (e as Error).message }); log("upstox action failed", (e as Error).message); }
      }
      for (const a of (res.actions?.dhan ?? []) as Json[]) {
        const tk = tokens.dhan?.token, client = tokens.dhan?.client_id;
        if (!tk) continue;
        try {
          if (a.type === "SET_PNL_EXIT") {
            // try the product-type lists in order until Dhan accepts one
            let r: Json = {}, ok = false, used: string[] = [], lastErr = "";
            for (const pt of [a.productType, ...((a.productTypeFallbacks ?? []) as string[][])]) {
              try {
                r = await dhan(tk, "/pnlExit", { method: "POST", body: JSON.stringify({ dhanClientId: client,
                  profitValue: a.profitValue, lossValue: a.lossValue, productType: pt, enableKillSwitch: a.enableKillSwitch }) });
                // Dhan replies e.g. {"message":"PnlBase Exit added successfully"}; older docs show pnlExitStatus "ACTIVE"
                ok = String(r.pnlExitStatus ?? "").toUpperCase() === "ACTIVE" || /success/i.test(String(r.message ?? r.status ?? ""));
                if (ok) { used = pt; break; }
                lastErr = String(r.message ?? JSON.stringify(r)).slice(0, 160);
              } catch (e) { lastErr = (e as Error).message; if (!/product/i.test(lastErr)) break; }
            }
            results.push({ broker: "dhan", type: a.type, ok, detail: ok ? `[${used.join("+")}] ${r.message ?? ""}` : lastErr });
            log("dhan pnlExit", ok ? `ok ${used.join("+")}` : lastErr);
          } else if (a.type === "EXIT_ALL") {
            const cancelled = await dhanCancelFo(tk);
            const detail = `${cancelled ? `cancelled ${cancelled} pending F&O order(s); ` : ""}${await dhanExitAll(tk, client, dhPositions)}`;
            results.push({ broker: "dhan", type: a.type, ok: true, detail });
            log("dhan EXIT_ALL", detail);
          } else if (a.type === "KILL_SWITCH") {
            const r = await dhan(tk, "/killswitch?killSwitchStatus=ACTIVATE", { method: "POST" });
            const msg = String(r.killSwitchStatus ?? r.message ?? JSON.stringify(r));
            results.push({ broker: "dhan", type: a.type, ok: /activat/i.test(msg), detail: msg.slice(0, 160) });
            log("dhan kill switch", msg);
          }
        } catch (e) { results.push({ broker: "dhan", type: a.type, ok: false, detail: (e as Error).message }); log("dhan action failed", a.type, (e as Error).message); }
      }
      if (results.length) interval = 1_000; // report results quickly
    } catch (e) { log("sync failed:", (e as Error).message); interval = 10_000; }
    await sleep(interval);
  }
}

if (import.meta.main) main();
