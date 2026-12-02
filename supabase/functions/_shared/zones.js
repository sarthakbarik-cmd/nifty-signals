// COPY of docs/zones.js (deployed with the zonebt research function) — edit docs/zones.js, then copy.
// Intraday support / resistance zones (owner, 2 Dec 2026) — pure, no I/O. Used by the Practice Desk chart (docs/app.js)
// and the zone backtest (supabase/functions/zonebt). One copy: this file; the edge function is deployed with it as _shared/zones.js.
//
// On 15-minute candles of ONE day:
//  • swing low  = a candle whose low is the lowest of the 2 candles before and the 2 after (confirmed 30 min later);
//    swing high = the mirror. At the start of the day one candle before is enough.
//  • swing points (lows and highs) within ±tol points of each other form a zone; price = their average, touches = how many.
//  • a zone with ≥ minTouches is shown; below the price it is support (Z-S), above it resistance (Z-R).

export const ZONE_DEFAULTS = { tol: 10, minTouches: 2, left: 2, right: 2 };

/** Swing points confirmed by candle index `upto` (inclusive). bars: [{h, l, c}], oldest first. */
export function swings(bars, upto = bars.length - 1, o = ZONE_DEFAULTS) {
  const out = [];
  for (let i = 1; i + o.right <= upto; i++) {
    const lo = Math.max(0, i - o.left), win = bars.slice(lo, i + o.right + 1), b = bars[i];
    if (win.every((x, j) => lo + j === i || x.l > b.l)) out.push({ i, price: b.l, kind: "low" });
    if (win.every((x, j) => lo + j === i || x.h < b.h)) out.push({ i, price: b.h, kind: "high" });
  }
  return out;
}

/** Group swing points into zones (greedy, by price). */
export function zones(points, o = ZONE_DEFAULTS) {
  const sorted = [...points].sort((a, b) => a.price - b.price), out = [];
  for (const p of sorted) {
    const z = out[out.length - 1];
    if (z && p.price - z.lo <= 2 * o.tol && Math.abs(p.price - z.price) <= o.tol) {
      z.pts.push(p); z.lo = Math.min(z.lo, p.price); z.hi = Math.max(z.hi, p.price);
      z.price = z.pts.reduce((a, x) => a + x.price, 0) / z.pts.length; z.touches = z.pts.length;
      z.last = Math.max(z.last, p.i);
    } else out.push({ price: p.price, lo: p.price, hi: p.price, touches: 1, pts: [p], last: p.i });
  }
  return out.filter((z) => z.touches >= o.minTouches).map((z) => ({ ...z, price: Math.round(z.price * 100) / 100 }));
}

/** The nearest zone below and above `price` (what the chart shows). */
export function nearestZones(bars, price, upto = bars.length - 1, o = ZONE_DEFAULTS) {
  const zs = zones(swings(bars, upto, o), o);
  const below = zs.filter((z) => z.price < price).sort((a, b) => b.price - a.price)[0] ?? null;
  const above = zs.filter((z) => z.price > price).sort((a, b) => a.price - b.price)[0] ?? null;
  return { support: below, resistance: above };
}

/**
 * Backtest one day: every time price comes back to a level after it was known, did it bounce `bounce` points
 * before breaking `brk` points through? Levels = the confirmed zones (≥ minTouches) at that moment.
 * Same-candle bounce and break counts as a break (conservative). Returns [{side, price, touches, at, result}].
 */
export function testDay(bars, o = ZONE_DEFAULTS, bounce = 15, brk = 10) {
  const out = [], done = new Set();
  for (let t = 4; t < bars.length - 1; t++) {
    const known = zones(swings(bars, t, o), o);
    for (const z of known) {
      const key = Math.round(z.price / o.tol);
      if (done.has(key)) continue;
      const prev = bars[t].c, next = bars[t + 1];
      const side = prev > z.price + o.tol ? "S" : prev < z.price - o.tol ? "R" : null;
      if (!side) continue;
      const touched = side === "S" ? next.l <= z.price + o.tol : next.h >= z.price - o.tol;
      if (!touched) continue;
      done.add(key);
      out.push({ side, price: z.price, touches: z.touches, at: t + 1, result: resolve(bars, t + 1, z.price, side, bounce, brk) });
    }
  }
  return out;
}
/** Same test at a plain price (the baseline): any earlier candle close. */
export function testLevel(bars, t, price, side, bounce = 15, brk = 10) { return resolve(bars, t, price, side, bounce, brk); }
function resolve(bars, from, price, side, bounce, brk) {
  for (let k = from; k < bars.length; k++) {
    const b = bars[k];
    const broke = side === "S" ? b.c < price - brk : b.c > price + brk;
    const bounced = side === "S" ? b.h >= price + bounce : b.l <= price - bounce;
    if (broke) return "BREAK";
    if (bounced && k > from) return "BOUNCE";
    if (bounced && k === from && (side === "S" ? b.c > price : b.c < price)) return "BOUNCE";
  }
  return "NONE";
}

// RESULT (2 Dec 2026, zonebt over 248 days, 1 Dec 2025 – 1 Dec 2026, 15-min, tol 10, ≥2 touches): zones did NOT react better than
// ordinary earlier prices tested the same way — bounce 15 before break 10: 81.8% (143 tests) vs baseline 79.0% (3,564);
// bounce 30 / break 15: 63.6% vs 68.6%; bounce 40 / break 20: 45.5% vs 56.6%; tol 15: 76.0% (192) vs 77.8%. Not shown on the chart.
