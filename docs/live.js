// Live charts: TradingView Lightweight Charts (free, Apache-2.0 — "Charting by TradingView" credit shown on every chart)
// fed by Upstox's live market feed. The browser connects straight to Upstox with a one-time link from the `trader`
// function, so live prices cost no Supabase calls and the Upstox token never reaches the browser. Display only.

const PROTO = `syntax = "proto3";
package com.upstox.marketdatafeederv3udapi.rpc.proto;
message DoubleValue { double value = 1; }
message LTPC {
  double ltp = 1;
  int64 ltt = 2;
  int64 ltq = 3;
  double cp = 4;
  DoubleValue iep = 5;
}
message MarketLevel {
  repeated Quote bidAskQuote = 1;
}
message MarketOHLC {
  repeated OHLC ohlc = 1;
}
message Quote {
  int64 bidQ = 1;
  double bidP = 2;
  int64 askQ = 3;
  double askP = 4;
}
message OptionGreeks {
  double delta = 1;
  double theta = 2;
  double gamma = 3;
  double vega = 4;
  double rho = 5;
}
message OHLC {
  string interval = 1;
  double open = 2;
  double high = 3;
  double low = 4;
  double close = 5;
  int64 vol = 6;
  int64 ts = 7;
}
enum Type{
  initial_feed = 0;
  live_feed = 1;
  market_info = 2;
}
message MarketFullFeed{
  LTPC ltpc = 1;
  MarketLevel marketLevel = 2;
  OptionGreeks optionGreeks = 3;
  MarketOHLC marketOHLC = 4;
  double atp = 5; 
  int64 vtt = 6; 
  double oi = 7; 
  double iv = 8; 
  double tbq =9; 
  double tsq = 10; 
  double iep = 11;
  double rp = 12;
  int64 ieq = 13;
  int64 iiqTotal = 14;
  int64 iiqM = 15;
  bool casEligible = 16;
}
message IndexFullFeed{
  LTPC ltpc = 1;
  MarketOHLC marketOHLC = 2;
}
message FullFeed {
  oneof FullFeedUnion {
    MarketFullFeed marketFF = 1;
    IndexFullFeed indexFF = 2;
  }
}
message FirstLevelWithGreeks{
  LTPC ltpc = 1;
  Quote firstDepth = 2;
  OptionGreeks optionGreeks = 3;
  int64 vtt = 4; 
  double oi = 5; 
  double iv = 6; 
}
message Feed {
  oneof FeedUnion {
    LTPC ltpc = 1;
    FullFeed fullFeed = 2;
    FirstLevelWithGreeks firstLevelWithGreeks = 3;
  }
  RequestMode requestMode = 4;
}
enum RequestMode {
  ltpc = 0;
  full_d5 = 1;
  option_greeks = 2;
  full_d30 = 3;
}
enum MarketStatus {
  PRE_OPEN_START = 0;
  PRE_OPEN_END = 1;
  NORMAL_OPEN = 2;
  NORMAL_CLOSE = 3;
  CLOSING_START = 4;
  CLOSING_END = 5;
}
message StatusInfo {
  string status = 1;
  int64 updatedTime = 2;
}
message MarketInfo {
  map<string, MarketStatus> segmentStatus = 1;
  map<string, StatusInfo> casMarketStatus = 2;
  map<string, StatusInfo> preOpenSessionStatus = 3;
}
message FeedResponse{
  Type type = 1;
  map<string, Feed> feeds = 2;
  int64 currentTs = 3;
  MarketInfo marketInfo = 4;
}`;
const IST = 19800; // seconds: Lightweight Charts shows UTC, so times are shifted to read as IST

// ---------------------------------------------------------------- Upstox live feed (one shared connection)
export class LiveFeed {
  constructor(getUrl) {
    this.getUrl = getUrl; this.ws = null; this.subs = new Map(); this.listeners = new Set(); this.status = "off";
    this.statusListeners = new Set(); this.tries = 0; this.timer = null; this.type = null;
  }
  onTick(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  onStatus(fn) { this.statusListeners.add(fn); fn(this.status); return () => this.statusListeners.delete(fn); }
  setStatus(s) { this.status = s; this.statusListeners.forEach((f) => f(s)); }
  static marketHours() {
    if (window.__NG_FORCE_MARKET) return true; // test hook
    const d = new Date(Date.now() + IST * 1000), wd = d.getUTCDay(), m = d.getUTCHours() * 60 + d.getUTCMinutes();
    return wd >= 1 && wd <= 5 && m >= 9 * 60 && m <= 15 * 60 + 35;
  }
  subscribe(keys, mode = "ltpc") {
    const fresh = keys.filter((k) => k && this.subs.get(k) !== mode && !(mode === "ltpc" && this.subs.get(k) === "full"));
    fresh.forEach((k) => this.subs.set(k, mode));
    if (fresh.length) this.send("sub", fresh, mode);
    this.ensure();
  }
  unsubscribe(keys) {
    const gone = keys.filter((k) => this.subs.delete(k));
    if (gone.length) this.send("unsub", gone);
  }
  send(method, keys, mode) {
    if (this.ws?.readyState !== 1 || !keys.length) return;
    const data = { instrumentKeys: keys }; if (mode) data.mode = mode;
    this.ws.send(new TextEncoder().encode(JSON.stringify({ guid: crypto.randomUUID(), method, data })));
  }
  async ensure() {
    if (this.ws || this.connecting || !this.subs.size) return;
    if (!LiveFeed.marketHours()) { this.setStatus("closed"); clearTimeout(this.timer); this.timer = setTimeout(() => this.ensure(), 60_000); return; }
    if (!window.protobuf) { this.setStatus("error"); return; }
    this.connecting = true; this.setStatus("connecting");
    try {
      this.type ??= window.protobuf.parse(PROTO).root.lookupType("com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse");
      const url = await this.getUrl();
      const ws = new WebSocket(url); ws.binaryType = "arraybuffer"; this.ws = ws;
      ws.onopen = () => {
        this.tries = 0; this.setStatus("live");
        const by = {}; for (const [k, m] of this.subs) (by[m] ??= []).push(k);
        for (const [m, keys] of Object.entries(by)) this.send("sub", keys, m);
      };
      ws.onmessage = (ev) => this.handle(ev.data);
      ws.onclose = () => { this.ws = null; this.setStatus("reconnecting"); this.retry(); };
      ws.onerror = () => { /* onclose follows */ };
    } catch (e) {
      console.warn("live feed:", e.message); this.ws = null; this.setStatus("error"); this.retry();
    } finally { this.connecting = false; }
  }
  retry() {
    clearTimeout(this.timer);
    if (this.tries >= 6) { this.setStatus("error"); return; } // give up quietly; a page refresh starts again
    const wait = Math.min(30_000, 2000 * 2 ** this.tries++);
    this.timer = setTimeout(() => this.ensure(), wait);
  }
  handle(buf) {
    let msg;
    try { msg = this.type.toObject(this.type.decode(new Uint8Array(buf)), { longs: Number, enums: String, defaults: false }); } catch { return; }
    for (const [key, f] of Object.entries(msg.feeds ?? {})) {
      const full = f.fullFeed?.indexFF ?? f.fullFeed?.marketFF;
      const ltpc = f.ltpc ?? full?.ltpc ?? f.firstLevelWithGreeks?.ltpc;
      if (!ltpc?.ltp) continue;
      const i1 = (full?.marketOHLC?.ohlc ?? []).filter((o) => o.interval === "I1").sort((a, b) => a.ts - b.ts);
      const tick = { key, ltp: ltpc.ltp, ltt: Number(ltpc.ltt) || Number(msg.currentTs) || Date.now(), cp: ltpc.cp, i1 };
      this.listeners.forEach((fn) => fn(tick));
    }
  }
}

// ---------------------------------------------------------------- helpers
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const toBarTime = (t) => Math.floor(Date.parse(t) / 1000) + IST;            // "2026-11-27T09:15:00+05:30" → IST-as-UTC seconds
const istLocal = (t) => Math.floor(Date.parse(t + ":00Z") / 1000);           // "2026-11-27T10:47" (IST, no zone) → same scale
const bucket = (sec, tf) => sec - (sec % (tf * 60));
const hexA = (hex, a) => { const h = hex.replace("#", ""), n = parseInt(h.length === 3 ? [...h].map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; };

export function aggregate(base, tf) {
  if (tf === 1) return base.map((b) => ({ ...b }));
  const out = [];
  for (const b of base) {
    const t = bucket(b.time, tf), last = out[out.length - 1];
    if (last && last.time === t) { last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close; }
    else out.push({ time: t, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}
export function ema(bars, n) {
  const k = 2 / (n + 1), out = []; let e = null;
  for (const b of bars) { e = e == null ? b.close : b.close * k + e * (1 - k); out.push({ time: b.time, value: Math.round(e * 100) / 100 }); }
  return out;
}

// CPR shaded band (TC–BC) drawn behind the candles.
class Band {
  constructor(lo, hi, color) { this.lo = lo; this.hi = hi; this.color = color; this.series = null; }
  attached({ series }) { this.series = series; }
  updateAllViews() {}
  paneViews() {
    const self = this;
    return [{ zOrder: () => "bottom", renderer: () => ({ draw: (target) => target.useBitmapCoordinateSpace((s) => {
      if (!self.series || self.lo == null) return;
      const y1 = self.series.priceToCoordinate(self.hi), y2 = self.series.priceToCoordinate(self.lo);
      if (y1 == null || y2 == null) return;
      s.context.fillStyle = self.color;
      s.context.fillRect(0, Math.min(y1, y2) * s.verticalPixelRatio, s.bitmapSize.width, Math.abs(y2 - y1) * s.verticalPixelRatio);
    }) }) }];
  }
}

// ---------------------------------------------------------------- chart
export class LiveChart {
  constructor(el, opts = {}) {
    this.el = el; this.tf = opts.tf ?? 5; this.showEma = opts.ema ?? true; this.base = []; this.levels = []; this.lines = [];
    this.tradeLines = []; this.markers = []; this.band = null; this.pending = false;
    const L = window.LightweightCharts;
    this.chart = L.createChart(el, {
      autoSize: true, height: opts.height ?? 380,
      layout: { background: { type: "solid", color: "transparent" }, textColor: css("--muted"), fontFamily: "Inter, system-ui, sans-serif", fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: css("--line-soft") }, horzLines: { color: css("--line-soft") } },
      rightPriceScale: { borderColor: css("--line"), scaleMargins: { top: 0.08, bottom: 0.08 } },
      timeScale: { borderColor: css("--line"), timeVisible: true, secondsVisible: false, rightOffset: 4 },
      crosshair: { mode: L.CrosshairMode.Normal },
      localization: { priceFormatter: (p) => p.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) },
    });
    this.candles = this.chart.addCandlestickSeries({ priceLineVisible: true, lastValueVisible: true,
      autoscaleInfoProvider: (orig) => this.autoscale(orig()) });
    this.ema20 = this.chart.addLineSeries({ lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    this.ema50 = this.chart.addLineSeries({ lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    this.applyTheme();
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.retheme());
    window.addEventListener("nd-theme", () => this.retheme()); // Settings → Theme
  }
  retheme() { this.applyTheme(); this.drawLevels(); this.drawTrade(this.trade); if (this.guideLines?.length) this.drawGuide(this.guide); }
  applyTheme() {
    const up = css("--up"), down = css("--down");
    this.chart.applyOptions({ layout: { textColor: css("--muted") }, grid: { vertLines: { color: css("--line-soft") }, horzLines: { color: css("--line-soft") } },
      rightPriceScale: { borderColor: css("--line") }, timeScale: { borderColor: css("--line") } });
    this.candles.applyOptions({ upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down });
    this.ema20.applyOptions({ color: "#f59e0b" });
    this.ema50.applyOptions({ color: css("--accent") });
    if (this.band) this.band.color = hexA(css("--accent"), 0.12);
  }
  // keep nearby levels inside the visible price range (far ones stay off-screen)
  autoscale(info) {
    if (!info?.priceRange || !(this.levels.length || this.guidePrices?.length)) return info;
    let { minValue: lo, maxValue: hi } = info.priceRange; const span = Math.max(hi - lo, 40);
    for (const g of this.guidePrices ?? []) { lo = Math.min(lo, g); hi = Math.max(hi, g); } // a practised alert's +30 / −20 always in view
    for (const l of this.levels) if (l.price >= lo - 0.5 * span && l.price <= hi + 0.5 * span) { lo = Math.min(lo, l.price); hi = Math.max(hi, l.price); }
    return { ...info, priceRange: { minValue: lo, maxValue: hi } };
  }
  setCandles(rows) {
    this.base = rows.map((c) => ({ time: toBarTime(c.t), open: c.o, high: c.h, low: c.l, close: c.c }));
    this.render(true);
  }
  setTf(tf) { this.tf = tf; this.render(true); }
  setEma(on) { this.showEma = on; this.render(true); }
  render(full) {
    const bars = aggregate(this.base, this.tf);
    this.candles.setData(bars);
    this.ema20.setData(this.showEma ? ema(bars, 20) : []);
    this.ema50.setData(this.showEma ? ema(bars, 50) : []);
    this.candles.setMarkers(this.markers.map((m) => ({ ...m, time: bucket(m.time, this.tf) })).filter((m) => bars.some((b) => b.time === m.time)).sort((a, b) => a.time - b.time));
    if (full) this.chart.timeScale().fitContent();
  }
  // live tick → update the forming 1-minute candle, redraw at most once per animation frame
  tick(t) {
    let sec = bucket(Math.floor(t.ltt / 1000) + IST, 1), last = this.base[this.base.length - 1];
    if (!last && !t.i1?.length) return;
    for (const o of t.i1 ?? []) { // exchange 1-minute OHLC (full mode) when available
      const ot = bucket(Math.floor(Number(o.ts) / 1000) + IST, 1), b = this.base.find((x) => x.time === ot);
      if (b) Object.assign(b, { open: o.open, high: o.high, low: o.low, close: o.close });
      else if (!last || ot > last.time) this.base.push({ time: ot, open: o.open, high: o.high, low: o.low, close: o.close });
      last = this.base[this.base.length - 1];
    }
    if (last && sec < last.time) sec = last.time;
    if (last && sec === last.time) { last.high = Math.max(last.high, t.ltp); last.low = Math.min(last.low, t.ltp); last.close = t.ltp; }
    else if (!last || sec > last.time) this.base.push({ time: sec, open: t.ltp, high: t.ltp, low: t.ltp, close: t.ltp });
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.renderLast(); });
  }
  renderLast() {
    const bars = aggregate(this.base.slice(-this.tf * 2 - 1), this.tf), bar = bars[bars.length - 1];
    if (!bar) return;
    const prevLen = this.lastLen ?? 0, all = aggregate(this.base, this.tf);
    if (all.length !== prevLen) { this.lastLen = all.length; return this.render(false); } // new bar: full recompute (EMAs)
    this.candles.update(bar);
    if (this.showEma) for (const [s, n] of [[this.ema20, 20], [this.ema50, 50]]) { const e = ema(all, n); s.update(e[e.length - 1]); }
  }
  /** levels: [{price, title, kind: res|sup|piv|ref}], band: {lo, hi} */
  setLevels(levels, band) {
    this.levels = levels; this.bandRange = band; this.drawLevels();
  }
  drawLevels() {
    this.lines.forEach((l) => this.candles.removePriceLine(l)); this.lines = [];
    const L = window.LightweightCharts, col = { res: css("--down"), sup: css("--up"), piv: css("--accent"), ref: css("--faint") };
    for (const l of this.levels) this.lines.push(this.candles.createPriceLine({ price: l.price, title: l.title, color: col[l.kind] ?? col.ref,
      lineWidth: l.kind === "piv" ? 1 : 1, lineStyle: l.kind === "ref" ? L.LineStyle.Dashed : L.LineStyle.Solid, axisLabelVisible: true }));
    if (this.band) { this.candles.detachPrimitive(this.band); this.band = null; }
    if (this.bandRange) { this.band = new Band(this.bandRange.lo, this.bandRange.hi, hexA(css("--accent"), 0.12)); this.candles.attachPrimitive(this.band); }
    this.lastLen = 0; this.render(false);
  }
  /** markers: [{time: "YYYY-MM-DDTHH:MM" IST or ISO with zone, text, kind: buy|sell|win|loss|exit}] */
  setMarkers(list) {
    const up = css("--up"), down = css("--down"), mut = css("--muted");
    this.markers = list.map((m) => {
      const time = /[zZ]|[+-]\d\d:\d\d$/.test(m.time) ? toBarTime(m.time) : istLocal(m.time.slice(0, 16));
      const entry = m.kind === "buy" || m.kind === "sell";
      return { time, text: m.text, position: m.kind === "sell" ? "aboveBar" : entry ? "belowBar" : "aboveBar",
        shape: m.kind === "buy" ? "arrowUp" : m.kind === "sell" ? "arrowDown" : "circle",
        color: m.kind === "win" ? up : m.kind === "loss" ? down : entry ? css("--accent") : mut };
    });
    this.render(false);
  }
  /** trade: {entry, sl, target} or null — practice trade lines */
  drawTrade(trade) {
    this.trade = trade;
    this.tradeLines.forEach((l) => this.candles.removePriceLine(l)); this.tradeLines = [];
    if (!trade) return;
    const L = window.LightweightCharts;
    const add = (price, title, color, style = L.LineStyle.Solid) => price != null && this.tradeLines.push(this.candles.createPriceLine({ price, title, color, lineWidth: 2, lineStyle: style, axisLabelVisible: true }));
    add(trade.entry, "Entry", css("--muted"), L.LineStyle.Dotted);
    add(trade.sl, trade.trailing ? "Trailing SL" : "SL", css("--down"));
    add(trade.target, "Target", css("--up"));
  }
  /** guide: {entry, target, stop, label} or null — a Signal Desk alert's levels (temporary, from "Practise this") */
  drawGuide(g) {
    this.guide = g;
    (this.guideLines ?? []).forEach((l) => this.candles.removePriceLine(l)); this.guideLines = [];
    this.guidePrices = g ? [g.entry, g.target, g.stop].filter((x) => x != null) : [];
    if (!g) return;
    const L = window.LightweightCharts;
    const add = (price, title, color) => price != null && this.guideLines.push(this.candles.createPriceLine({ price, title, color, lineWidth: 1, lineStyle: L.LineStyle.Dashed, axisLabelVisible: true }));
    add(g.entry, g.label ?? "Signal", css("--accent"));
    add(g.target, "+30", css("--up"));
    add(g.stop, "−20", css("--down"));
  }
  destroy() { this.chart.remove(); }
}
