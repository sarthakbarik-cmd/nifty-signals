// Dashboard: Today (levels, Phase 2) and Data (candles, Phase 1) — Supabase edition.
// Reads tables through owner-only RLS and calls the `api` Edge Function. No order actions anywhere.
import { LiveChart, LiveFeed } from "./live.js?v=20261202d"; // ?v= : bump with index.html so files always match
const { supabaseUrl, supabaseKey } = window.NIFTY_CONFIG;
const sb = window.supabase.createClient(supabaseUrl, supabaseKey);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (x, d = 2) => (x == null ? "–" : Number(x).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: d }));

// ---------- data helpers
async function rows(q) {
  const { data, error } = await q;
  if (error) throw error;
  return data;
}
const one = async (q) => (await rows(q.maybeSingle())) ?? null;
const config = async (key) => (await one(sb.from("app_config").select("value").eq("key", key)))?.value ?? null;

/** Call the `api` Edge Function; throws Error(message) with the server's error text. */
async function api(action, extra = {}) {
  const { data, error } = await sb.functions.invoke("api", { body: { action, ...extra } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return data;
}

// levels row (snake_case) -> the shape the views use
function lvFromRow(d) {
  if (!d || d.p == null) return null;
  return {
    date: d.date, based_on: d.based_on, P: d.p, BC: d.bc, TC: d.tc, R1: d.r1, R2: d.r2, S1: d.s1, S2: d.s2,
    PDH: d.pdh, PDL: d.pdl, PDC: d.pdc, cpr_width: d.cpr_width, no_trade: d.no_trade,
    maxCallOI: d.max_call_oi, maxCallOI_oi: d.max_call_oi_oi, maxPutOI: d.max_put_oi, maxPutOI_oi: d.max_put_oi_oi,
    call_oi_top: d.call_oi_top, put_oi_top: d.put_oi_top, oi_expiry: d.oi_expiry, oi_spot: d.oi_spot, oi_at: d.oi_at,
  };
}

// ---------- date helpers (IST)
const istToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
const shiftDate = (iso, days) => {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const fmtTime = (ts) => new Date(ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const fmtDay = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

// ---------- tabs
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  $("tab-today").classList.toggle("hidden", name !== "today");
  $("tab-data").classList.toggle("hidden", name !== "data");
  $("tab-signals").classList.toggle("hidden", name !== "signals");
  $("tab-results").classList.toggle("hidden", name !== "results");
  $("tab-practice").classList.toggle("hidden", name !== "practice");
  $("tab-guard").classList.toggle("hidden", name !== "guard");
  $("tab-settings").classList.toggle("hidden", name !== "settings");
  $("btn-settings").setAttribute("aria-selected", String(name === "settings"));
  if (name === "settings") settingsOpen();
  window.scrollTo({ top: 0 });
  if (name === "practice") practiceOpen(); else practiceStop();
  if (name === "guard") guardOpen();
  if (name === "today") loadOverview();
  if (name === "data") { loadDay($("day").value); loadLogs(); }
  if (name === "signals") { sdOpen(); loadSignals(); } else sdStop();
  if (name === "results") loadResults();
}

// ---------- auth (email + password; owner account only)
$("signin-form").onsubmit = async (e) => {
  e.preventDefault();
  $("signin-error").textContent = "";
  $("btn-signin").disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $("si-email").value.trim(), password: $("si-password").value });
  $("btn-signin").disabled = false;
  if (error) $("signin-error").textContent = error.message;
};

let shownFor; // undefined until the first auth event, so the signed-out view is shown too
sb.auth.onAuthStateChange((_event, session) => {
  const user = session?.user ?? null;
  if ((user?.id ?? null) === shownFor) return; // ignore token refreshes
  shownFor = user?.id ?? null;
  // Run outside the auth callback (supabase-js recommends not awaiting inside it).
  setTimeout(() => onUser(user), 0);
});

async function onUser(user) {
  $("signed-out").classList.toggle("hidden", !!user);
  $("app").classList.toggle("hidden", !user);
  $("user-box").innerHTML = user ? `Signed in as <b>${esc(user.email)}</b>` : "";
  $("pw-user").value = user?.email ?? "";
  if (!user) return;
  $("btn-signout").onclick = () => sb.auth.signOut();
  try {
    if (!(await rows(sb.rpc("is_owner")))) {
      $("app").innerHTML = `<section class="card error">This account is not the owner. Sign out and use the owner account.</section>`;
      return;
    }
    await Promise.all([loadUpstoxStatus(), loadLevels()]);
    loadOverview();
  } catch (e) {
    console.error(e);
    $("levels").innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// ---------- Upstox login
/** Updates the Upstox box; returns true when logged in. */
async function loadUpstoxStatus() {
  const s = await config("upstox_status");
  const el = $("upstox-status");
  const exp = s?.expires_at ? new Date(s.expires_at) : null;
  const ok = Boolean(s?.logged_in && exp && exp > new Date());
  const side = $("side-status");
  side.className = `side-status ${ok ? "ok" : "err"}`;
  side.textContent = ok ? "Upstox connected" : "Upstox not logged in";
  $("ov-conn-up").className = `dot ${ok ? "ok" : "err"}`;
  $("ov-conn-up").textContent = ok ? "Upstox connected" : "Upstox not logged in";
  if (ok) {
    el.className = "status ok";
    el.textContent = `Logged in${s.user_name ? " as " + s.user_name : ""} · valid until ${fmtTime(exp)} IST`;
  } else {
    el.className = "status err";
    el.textContent = s?.invalid_reason ? `Not logged in (${s.invalid_reason})` : "Not logged in";
  }
  return ok;
}

// After an approval request: check every 4 s (up to 3 min) and turn green by itself.
let approvalWatch = null;
function watchForApproval() {
  clearInterval(approvalWatch);
  const msg = $("upstox-request-msg");
  const started = Date.now();
  approvalWatch = setInterval(async () => {
    try {
      if (await loadUpstoxStatus()) {
        clearInterval(approvalWatch);
        msg.textContent = "✅ Approved — you're logged in.";
      } else if (Date.now() - started > 180_000) {
        clearInterval(approvalWatch);
        msg.textContent = "Still waiting for approval. Approve in the Upstox app / WhatsApp, or use Login to Upstox.";
      }
    } catch { /* network blip: try again on the next tick */ }
  }, 4000);
}

// Coming back to this tab (e.g. from WhatsApp) re-checks the login straight away.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && shownFor) loadUpstoxStatus().catch(() => {});
});

$("btn-upstox-request").onclick = async (ev) => {
  const msg = $("upstox-request-msg");
  ev.target.disabled = true;
  try {
    const r = await api("request_token");
    if (r.sent) {
      msg.textContent = "Sent. Open the Upstox app (or WhatsApp) and tap Approve — this page will update by itself.";
      watchForApproval();
    } else {
      msg.textContent = `Not sent: ${r.reason}.`;
    }
  } catch (e) {
    msg.textContent = "Could not send the request: " + e.message;
  } finally {
    ev.target.disabled = false;
  }
};

$("btn-upstox").onclick = async (ev) => {
  ev.target.disabled = true;
  try {
    location.href = (await api("login_url")).url;
  } catch (e) {
    alert("Could not start Upstox login: " + e.message);
    ev.target.disabled = false;
  }
};

// =====================================================================
// TODAY: levels
// =====================================================================
let currentLevels = null;

async function loadLevels(date) {
  let lv;
  if (date) {
    lv = lvFromRow(await one(sb.from("levels").select("*").eq("date", date)));
  } else {
    // Prefer today's levels; otherwise the newest (e.g. next session's, after 15:45).
    lv = lvFromRow(await one(sb.from("levels").select("*").eq("date", istToday())))
      ?? lvFromRow((await rows(sb.from("levels").select("*").not("p", "is", null).order("date", { ascending: false }).limit(1)))[0]);
  }
  currentLevels = lv;
  $("lv-date").value = lv?.date || date || istToday();
  if (!lv) {
    $("levels").innerHTML = `<p class="hint">No levels stored for ${esc(date || "any day")} yet. They are computed at 15:45 from the day's candle,
      or for every day you fetch on the Data tab.</p>`;
    $("lv-chart").innerHTML = ""; $("lv-legend").innerHTML = ""; $("chart-title").textContent = "Chart";
    return;
  }
  renderLevels(lv, await config("instruments"));
  loadLevelChart(lv);
}

async function stepLevels(dir) {
  const cur = $("lv-date").value || istToday();
  let q = sb.from("levels").select("date").not("p", "is", null);
  q = dir < 0 ? q.lt("date", cur).order("date", { ascending: false }) : q.gt("date", cur).order("date", { ascending: true });
  const r = await rows(q.limit(1));
  if (r.length) loadLevels(r[0].date);
}
$("btn-lv-prev").onclick = () => stepLevels(-1);
$("btn-lv-next").onclick = () => stepLevels(1);
$("lv-date").onchange = () => loadLevels($("lv-date").value);

function levelRows(lv) {
  // kind: res = resistance, sup = support, piv = pivot/CPR, ref = previous-day reference
  const rows = [
    ["R2", lv.R2, "res", "Resistance 2"], ["R1", lv.R1, "res", "Resistance 1"],
    ["PDH", lv.PDH, "ref", "Previous day high"],
    ["TC", lv.TC, "piv", "CPR top"], ["P", lv.P, "piv", "Pivot"], ["BC", lv.BC, "piv", "CPR bottom"],
    ["PDC", lv.PDC, "ref", "Previous day close"], ["PDL", lv.PDL, "ref", "Previous day low"],
    ["S1", lv.S1, "sup", "Support 1"], ["S2", lv.S2, "sup", "Support 2"],
  ];
  if (lv.maxCallOI != null) rows.push(["Call OI", lv.maxCallOI, "res", "Max call OI strike"]);
  if (lv.maxPutOI != null) rows.push(["Put OI", lv.maxPutOI, "sup", "Max put OI strike"]);
  return rows.sort((a, b) => b[1] - a[1]);
}

function renderLevels(lv, inst) {
  const isToday = lv.date === istToday();
  const nt = lv.no_trade;
  const ladder = levelRows(lv).map(([k, v, kind, label]) =>
    `<tr class="${["TC", "P", "BC"].includes(k) ? "cpr" : ""}"><td><span class="mark ${kind}"></span>${esc(label)}</td>
     <td class="mono">${num(v)}</td><td class="kind">${esc(k)}</td></tr>`).join("");

  const oi = lv.maxCallOI != null
    ? `<p>Resistance <b class="mono">${num(lv.maxCallOI)}</b> CE · OI ${num(lv.maxCallOI_oi, 0)}</p>
       <p>Support <b class="mono">${num(lv.maxPutOI)}</b> PE · OI ${num(lv.maxPutOI_oi, 0)}</p>
       <p class="hint">Expiry ${esc(lv.oi_expiry)} · spot ${num(lv.oi_spot)} · ${fmtTime(lv.oi_at)}<br>
         Top call OI: ${(lv.call_oi_top || []).map((r) => num(r.strike)).join(", ")} · Top put OI: ${(lv.put_oi_top || []).map((r) => num(r.strike)).join(", ")}</p>`
    : `<p class="hint">Filled at 09:20 on ${esc(fmtDay(lv.date))} from the option chain.</p>`;
  const instBox = inst && inst.for_date === lv.date
    ? `<div class="box"><h3>Contracts</h3>
        <p>Trade expiry <b>${esc(inst.trade_expiry)}</b>${inst.rolled_to_next ? " (rolled: expiry day / day before)" : ""}</p>
        <p>Lot size <b>${num(inst.lot_size, 0)}</b> · current expiry ${esc(inst.current_expiry)}</p></div>`
    : "";

  $("levels").innerHTML = `
    <p class="sub">For <b>${esc(fmtDay(lv.date))}</b>${isToday ? " (today)" : ""} · from ${esc(lv.based_on)}'s daily candle</p>
    <div class="grid2">
      <div><table class="ladder">${ladder}</table></div>
      <div>
        <div class="box"><h3>No-trade zone</h3>
          <p>Inside CPR: <b class="mono">${num(nt.cpr_low)} – ${num(nt.cpr_high)}</b> (width ${num(lv.cpr_width)})</p>
          <p>Near PDC (±${num(nt.pdc_band)}): <b class="mono">${num(nt.pdc_low)} – ${num(nt.pdc_high)}</b></p>
        </div>
        <div class="box"><h3>Option OI</h3>${oi}
          ${isToday ? `<button id="btn-oi">Refresh OI now</button>` : ""}</div>
        ${instBox}
      </div>
    </div>
    ${mathsBlock(lv)}`;
  if (isToday) $("btn-oi").onclick = refreshOI;
}

// Independent re-calculation in the browser so the owner can verify the stored numbers.
function mathsBlock(lv) {
  const H = lv.PDH, L = lv.PDL, C = lv.PDC;
  const r2 = (x) => Math.round(x * 100) / 100;
  const P = (H + L + C) / 3;
  let BC = (H + L) / 2, TC = 2 * P - BC;
  const swapped = BC > TC;
  if (swapped) [BC, TC] = [TC, BC];
  const calc = { P, BC, TC, R1: 2 * P - L, S1: 2 * P - H, R2: P + (H - L), S2: P - (H - L) };
  const ok = Object.entries(calc).every(([k, v]) => Math.abs(r2(v) - lv[k]) < 0.011);
  const f = (x) => r2(x).toFixed(2);
  return `<details class="maths"><summary>Check the maths ${ok ? '<span class="ok">✓ matches stored levels</span>' : '<span class="err">✗ differs from stored levels</span>'}</summary>
<pre>From ${esc(lv.based_on)}:  H = ${f(H)}   L = ${f(L)}   C = ${f(C)}   (H − L = ${f(H - L)})

P  = (H + L + C) / 3 = (${f(H)} + ${f(L)} + ${f(C)}) / 3 = ${f(P)}
BC = (H + L) / 2     = (${f(H)} + ${f(L)}) / 2 = ${f((H + L) / 2)}
TC = 2P − BC         = ${f(2 * P)} − ${f((H + L) / 2)} = ${f(2 * P - (H + L) / 2)}${swapped ? "\n     BC > TC, so they are swapped → CPR = " + f(BC) + " – " + f(TC) : ""}
R1 = 2P − L = ${f(2 * P)} − ${f(L)} = ${f(calc.R1)}
S1 = 2P − H = ${f(2 * P)} − ${f(H)} = ${f(calc.S1)}
R2 = P + (H − L) = ${f(P)} + ${f(H - L)} = ${f(calc.R2)}
S2 = P − (H − L) = ${f(P)} − ${f(H - L)} = ${f(calc.S2)}
No-trade near PDC = ${f(C)} ± ${lv.no_trade.pdc_band} = ${f(C - lv.no_trade.pdc_band)} – ${f(C + lv.no_trade.pdc_band)}</pre></details>`;
}

async function refreshOI(ev) {
  ev.target.disabled = true; ev.target.textContent = "Refreshing…";
  try {
    await api("refresh_premarket");
    await loadLevels(currentLevels?.date);
  } catch (e) {
    alert("OI refresh failed: " + e.message);
    ev.target.disabled = false; ev.target.textContent = "Refresh OI now";
  }
}

// ---------- levels chart
// ---------- live charts (TradingView Lightweight Charts + Upstox live feed)
const NIFTY_KEY = "NSE_INDEX|Nifty 50";
const feed = new LiveFeed(async () => (await trader("feed_url")).url);
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const OV = { chart: null, tf: Number(store.get("ov-tf", 5)), ema: store.get("ov-ema", "1") === "1" };
const FEED_TEXT = { live: ["Live", "ok"], connecting: ["Connecting…", "warn"], reconnecting: ["Reconnecting…", "warn"], closed: ["Market closed", ""],
  error: ["Live feed unavailable", "err"], off: ["–", ""] };
feed.onStatus((st) => document.querySelectorAll(".feed-status").forEach((el) => {
  const [t, c] = FEED_TEXT[st] ?? [st, ""]; el.textContent = t; el.className = `pill feed-status ${c} ${st === "live" ? "live" : ""}`;
}));
feed.onTick((t) => { if (OV.chart && t.key === NIFTY_KEY) OV.chart.tick(t); if (PC.chart && t.key === PC.key) PC.chart.tick(t); ladderTick(t); sdTick(t); });
function segInit(id, attr, value, onPick) {
  const el = $(id);
  const mark = (v) => el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset[attr] === String(v)));
  mark(value);
  el.querySelectorAll("button").forEach((b) => (b.onclick = () => { mark(b.dataset[attr]); onPick(b.dataset[attr]); }));
}
segInit("ov-tf", "tf", OV.tf, (v) => { OV.tf = +v; store.set("ov-tf", v); OV.chart?.setTf(OV.tf); });
$("ov-ema").classList.toggle("on", OV.ema); $("ov-ema").setAttribute("aria-pressed", String(OV.ema));
$("ov-ema").onclick = () => { OV.ema = !OV.ema; store.set("ov-ema", OV.ema ? "1" : "0"); $("ov-ema").classList.toggle("on", OV.ema); $("ov-ema").setAttribute("aria-pressed", String(OV.ema)); OV.chart?.setEma(OV.ema); };

/** Off market hours without an Upstox login (after 03:30, weekends): the last 2 saved sessions, still interactive. */
async function storedCandles(lv) {
  const days = await rows(sb.from("candles_1m").select("date,candles").lte("date", lv.date).order("date", { ascending: false }).limit(2));
  if (!days.length) throw new Error("no saved candles");
  return { last: days[0].date, candles: days.reverse().flatMap((d) => d.candles).map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c })) };
}
async function liveOverview(lv) {
  let r = null, saved = null;
  try { r = await trader("chart", { key: NIFTY_KEY, days: 2 }); } catch (e) { console.warn("Upstox chart unavailable, using saved candles:", e.message); }
  if (!r?.candles?.length) { saved = await storedCandles(lv); r = { candles: saved.candles }; }
  if (!OV.chart) { $("lv-chart").innerHTML = ""; $("lv-chart").classList.add("live"); OV.chart = new LiveChart($("lv-chart"), { tf: OV.tf, ema: OV.ema }); }
  OV.chart.setCandles(r.candles);
  OV.chart.setLevels(levelRows(lv).map(([, v, kind, label]) => ({ price: v, title: label, kind })), { lo: Math.min(lv.BC, lv.TC), hi: Math.max(lv.BC, lv.TC) });
  if (!saved) feed.subscribe([NIFTY_KEY], "full");
  $("chart-title").textContent = saved ? `Nifty 50 · saved to ${fmtDay(saved.last)} · levels for ${fmtDay(lv.date)}` : `Nifty 50 · levels for ${fmtDay(lv.date)}`;
  $("lv-legend").innerHTML = `
    <span><span class="swatch" style="background:var(--down)"></span>Resistance</span>
    <span><span class="swatch" style="background:var(--up)"></span>Support</span>
    <span><span class="swatch" style="background:color-mix(in srgb,var(--accent) 25%,transparent)"></span>CPR band</span>
    <span><span class="swatch" style="background:var(--faint)"></span>Previous day (dashed)</span>
    ${OV.ema ? `<span><span class="swatch" style="background:#f59e0b"></span>EMA 20</span><span><span class="swatch" style="background:var(--accent)"></span>EMA 50</span>` : ""}`;
}

async function loadLevelChart(lv) {
  if (window.LightweightCharts) {
    try { await liveOverview(lv); return; } catch (e) { console.warn("live chart unavailable, showing stored candles:", e.message); }
  }
  if (OV.chart) { OV.chart.destroy(); OV.chart = null; $("lv-chart").classList.remove("live"); }
  let candles = [], title = "";
  if (lv.date === istToday()) {
    try {
      candles = (await api("today_candles")).candles || [];
      if (candles.length) title = `Today 15-min (live, ${new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })})`;
    } catch (e) { console.warn("live candles unavailable:", e.message); }
  }
  if (!candles.length) {
    candles = (await one(sb.from("candles_15m").select("candles").eq("date", lv.based_on)))?.candles ?? [];
    title = `${fmtDay(lv.based_on)} 15-min (the day these levels come from)`;
  }
  $("chart-title").textContent = title;
  lastLevelChart = { candles, lv };
  drawLevelChart(candles, lv);
}

let lastLevelChart = null;
function drawLevelChart(candles, lv) {
  const { svg, offChart } = priceChart(candles, lv, $("lv-chart").clientWidth);
  $("lv-chart").innerHTML = svg;
  bindTooltips($("lv-chart"));
  $("lv-legend").innerHTML = `
    <span><span class="swatch" style="background:var(--down)"></span>Resistance (R, call OI)</span>
    <span><span class="swatch" style="background:var(--up)"></span>Support (S, put OI)</span>
    <span><span class="swatch" style="background:color-mix(in srgb,var(--accent) 30%,transparent)"></span>CPR</span>
    <span><span class="swatch" style="background:color-mix(in srgb,var(--warn) 25%,transparent)"></span>PDC ± band</span>
    <span>Hollow candle = up, filled = down</span>
    ${offChart.length ? `<span>Off chart: ${offChart.map(([k, v]) => `${esc(k)} ${num(v)}`).join(" · ")}</span>` : ""}`;
}
$("btn-live").onclick = () => currentLevels && loadLevelChart(currentLevels);

// Redraw at the new width after rotation / resize (text stays legible).
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!OV.chart && lastLevelChart && !$("tab-today").classList.contains("hidden")) drawLevelChart(lastLevelChart.candles, lastLevelChart.lv);
    if (!$("tab-data").classList.contains("hidden")) loadDay($("day").value);
  }, 150);
});

// Candles + optional level lines. Returns SVG markup and the levels that did not fit.
function priceChart(candles, lv, width = 720) {
  const css = getComputedStyle(document.documentElement);
  const col = (n) => css.getPropertyValue(n).trim();
  const [up, down, muted, accent, warn, card] = ["--up", "--down", "--muted", "--accent", "--warn", "--card"].map(col);
  // Draw at the real on-screen width so text stays 11px on phones.
  const W = Math.max(300, Math.round(width));
  const H = Math.round(Math.min(380, Math.max(260, W * 0.62)));
  const padL = 46, padR = lv ? 74 : 8, padT = 10, padB = 24;
  const labelEvery = W < 520 ? 8 : 4;

  let lo = candles.length ? Math.min(...candles.map((c) => c.l)) : (lv ? lv.S1 : 0);
  let hi = candles.length ? Math.max(...candles.map((c) => c.h)) : (lv ? lv.R1 : 1);
  const lines = lv ? levelRows(lv).map(([k, v, kind]) => ({ k, v, kind })) : [];
  const offChart = [];
  if (lv) {
    // Show levels close to the price action; list the far ones under the chart.
    const span = Math.max(hi - lo, 40);
    const wLo = lo - 0.6 * span, wHi = hi + 0.6 * span;
    for (const L of lines) {
      if (L.v >= wLo && L.v <= wHi) { lo = Math.min(lo, L.v); hi = Math.max(hi, L.v); } else { L.off = true; offChart.push([L.k, L.v]); }
    }
    lo = Math.min(lo, lv.no_trade.pdc_low); hi = Math.max(hi, lv.no_trade.pdc_high);
  }
  const pad = (hi - lo) * 0.04 || 5;
  lo -= pad; hi += pad;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);
  const plotR = W - padR;

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="15-minute candles${lv ? " with levels" : ""}">`;
  for (let i = 0; i <= 4; i++) {
    const v = lo + ((hi - lo) * i) / 4;
    s += `<line x1="${padL}" x2="${plotR}" y1="${y(v)}" y2="${y(v)}" stroke="${muted}" stroke-opacity=".15"/>`;
    s += `<text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="${muted}">${Math.round(v)}</text>`;
  }
  if (lv) {
    const nt = lv.no_trade;
    s += `<rect x="${padL}" y="${y(nt.pdc_high)}" width="${plotR - padL}" height="${y(nt.pdc_low) - y(nt.pdc_high)}" fill="${warn}" fill-opacity=".12"/>`;
    s += `<rect x="${padL}" y="${y(lv.TC)}" width="${plotR - padL}" height="${Math.max(1.5, y(lv.BC) - y(lv.TC))}" fill="${accent}" fill-opacity=".22"/>`;
    // labels: keep ≥12px apart
    const shown = lines.filter((L) => !L.off).map((L) => ({ ...L, ly: y(L.v) })).sort((a, b) => a.ly - b.ly);
    for (let i = 1; i < shown.length; i++) if (shown[i].ly - shown[i - 1].ly < 12) shown[i].ly = shown[i - 1].ly + 12;
    for (const L of shown) {
      const stroke = { res: down, sup: up, piv: accent, ref: muted }[L.kind];
      const dash = L.kind === "ref" ? `stroke-dasharray="4 3"` : L.k.includes("OI") ? `stroke-dasharray="1 3"` : "";
      s += `<line x1="${padL}" x2="${plotR}" y1="${y(L.v)}" y2="${y(L.v)}" stroke="${stroke}" stroke-width="${L.kind === "piv" ? 1 : 1.5}" ${dash} stroke-opacity=".9"/>`;
      s += `<text x="${plotR + 4}" y="${L.ly + 4}" font-size="11" fill="${muted}">${esc(L.k)} ${Math.round(L.v)}</text>`;
    }
  }
  if (!candles.length) {
    s += `<text x="${(padL + plotR) / 2}" y="${H / 2}" text-anchor="middle" font-size="13" fill="${muted}">No candles stored for this day</text>`;
    return { svg: s + "</svg>", offChart };
  }
  const step = (plotR - padL) / Math.max(candles.length, 25);
  const bw = Math.max(3, step * 0.62);
  let hits = "";
  candles.forEach((c, i) => {
    const x = padL + i * step + step / 2;
    const isUp = c.c >= c.o;
    const color = isUp ? up : down;
    const top = y(Math.max(c.o, c.c)), bot = y(Math.min(c.o, c.c));
    s += `<line x1="${x}" x2="${x}" y1="${y(c.h)}" y2="${y(c.l)}" stroke="${color}" stroke-width="1.2"/>`;
    s += `<rect x="${x - bw / 2}" y="${top}" width="${bw}" height="${Math.max(1, bot - top)}" rx="1"
            fill="${isUp ? card : color}" stroke="${color}" stroke-width="1.2"/>`;
    if (i % labelEvery === 0) s += `<text x="${x}" y="${H - 6}" text-anchor="middle" font-size="11" fill="${muted}">${c.t.slice(11, 16)}</text>`;
    const tip = `${c.t.slice(11, 16)}  O ${num(c.o)}  H ${num(c.h)}  L ${num(c.l)}  C ${num(c.c)}`;
    hits += `<rect class="hit" x="${padL + i * step}" y="${padT}" width="${step}" height="${H - padT - padB}" fill="transparent" data-tip="${esc(tip)}"/>`;
  });
  return { svg: s + hits + "</svg>", offChart };   // hit targets on top of everything
}

function bindTooltips(container) {
  const tip = $("tooltip");
  const show = (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (!t) { tip.classList.add("hidden"); return; }
    tip.textContent = t.dataset.tip;
    tip.classList.remove("hidden");
    const pt = e.touches ? e.touches[0] : e;
    const x = Math.min(pt.clientX + 12, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${Math.max(8, pt.clientY - tip.offsetHeight - 12)}px`;
  };
  container.onmousemove = show;
  container.ontouchstart = show;
  container.ontouchmove = show;
  container.onmouseleave = () => tip.classList.add("hidden");
  container.ontouchend = () => setTimeout(() => tip.classList.add("hidden"), 1500);
}

// =====================================================================
// DATA: backfill, day check, logs (Phase 1)
// =====================================================================
const MAX_DAYS_PER_CALL = 15; // the Edge Function's per-run limit; longer ranges are split here

$("bf-to").value = shiftDate(istToday(), -1);
$("bf-from").value = shiftDate(istToday(), -21);
$("btn-backfill").onclick = async (ev) => {
  const out = $("bf-result");
  const from = $("bf-from").value, to = $("bf-to").value;
  if (!from || !to || to < from) { out.innerHTML = `<p class="error">Pick a valid From/To range.</p>`; return; }
  ev.target.disabled = true;
  const days = [];
  try {
    for (let start = from; start <= to; start = shiftDate(start, MAX_DAYS_PER_CALL)) {
      const end = shiftDate(start, MAX_DAYS_PER_CALL - 1) < to ? shiftDate(start, MAX_DAYS_PER_CALL - 1) : to;
      out.innerHTML = `<p class="hint">Fetching ${esc(start)} → ${esc(end)}… (${days.length} day(s) done)</p>`;
      try {
        days.push(...(await api("backfill", { from: start, to: end })).days);
      } catch (e) {
        if (/Range is empty/.test(e.message)) break; // reached today before 15:31
        throw e;
      }
    }
    const cls = { ok: "ok", warn: "warn", error: "err" };
    out.innerHTML = `<p>${days.length} trading day(s) ${esc(from)} → ${esc(to)}</p>
      <div class="table-wrap"><table><tr><th>Date</th><th>Status</th><th>15m</th><th>1m</th><th>Daily</th><th>Levels for</th></tr>
      ${days.map((d) => `<tr><td><a href="#" data-day="${esc(d.date)}">${esc(d.date)}</a></td>
        <td class="${cls[d.status]}">${esc(d.status)}</td><td>${d.counts["15m"]}/${d.counts["15m_expected"]}</td>
        <td>${d.counts["1m"]}/${d.counts["1m_expected"]}</td><td>${d.counts.daily}</td><td>${esc(d.levels_for || "–")}</td></tr>`).join("")}
      </table></div>`;
    out.querySelectorAll("a[data-day]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); setDay(a.dataset.day); }));
    loadLogs();
  } catch (e) {
    out.innerHTML = `<p class="error">${esc(e.message)}</p>${days.length ? `<p class="hint">${days.length} day(s) were stored before the error.</p>` : ""}`;
  } finally {
    ev.target.disabled = false;
  }
};

$("day").value = shiftDate(istToday(), -1);
$("day").onchange = () => loadDay($("day").value);
$("btn-day-prev").onclick = () => setDay(shiftDate($("day").value, -1));
$("btn-day-next").onclick = () => setDay(shiftDate($("day").value, 1));
function setDay(d) { $("day").value = d; loadDay(d); }

async function loadDay(day) {
  const [r, c15] = await Promise.all([
    one(sb.from("data_checks").select("*").eq("date", day)),
    one(sb.from("candles_15m").select("candles").eq("date", day)),
  ]);
  const box = $("day-check");
  if (!r) {
    box.innerHTML = `<p class="hint">No data stored for ${esc(day)} (weekend/holiday, or not fetched yet).</p>`;
    $("chart").innerHTML = ""; $("tbl-15m").innerHTML = "";
    return;
  }
  const cls = { ok: "ok", warn: "warn", error: "err" }[r.status];
  const d = r.daily;
  box.innerHTML = `
    <div class="status ${cls}">${esc(r.status.toUpperCase())} · checked ${fmtTime(r.checked_at)}</div>
    <div class="kv">
      <div><span>15-min</span>${r.counts["15m"]}/${r.counts["15m_expected"]}</div>
      <div><span>1-min</span>${r.counts["1m"]}/${r.counts["1m_expected"]}</div>
      ${d ? `<div><span>Open</span>${d.o}</div><div><span>High</span>${d.h}</div>
             <div><span>Low</span>${d.l}</div><div><span>Close (official)</span>${d.c}</div>` : ""}
    </div>
    ${r.issues.length ? `<ul class="issues">${r.issues.map((i) => `<li class="${esc(i.severity)}">${esc(i.msg)}</li>`).join("")}</ul>` : ""}`;
  const candles = c15?.candles ?? [];
  $("chart").innerHTML = priceChart(candles, null, $("chart").clientWidth).svg;
  bindTooltips($("chart"));
  $("tbl-15m").innerHTML = `<tr><th>Time</th><th>Open</th><th>High</th><th>Low</th><th>Close</th></tr>` +
    candles.map((c) => `<tr><td>${esc(c.t.slice(11, 16))}</td><td>${c.o}</td><td>${c.h}</td><td>${c.l}</td><td>${c.c}</td></tr>`).join("");
}

async function loadLogs() {
  const logs = await rows(sb.from("logs").select("ts,job,level,message").order("id", { ascending: false }).limit(15));
  $("logs").innerHTML = logs.map((l) => {
    const cls = { error: "err", warn: "warn" }[l.level] || "";
    return `<li><div class="meta">${fmtTime(l.ts)} · ${esc(l.job)} · <span class="${cls}">${esc(l.level)}</span></div>${esc(l.message)}</li>`;
  }).join("") || `<li class="hint">No logs yet.</li>`;
}

// =====================================================================
// SIGNALS (Phase 3)
// =====================================================================
async function loadSignals() {
  const box = $("signals");
  try {
    const list = await rows(sb.from("signals").select("*").order("date", { ascending: false }).order("id", { ascending: false }).limit(60));
    if (!list.length) { box.innerHTML = `<p class="hint">No signals yet. The scan runs after every 15-min candle (09:31–15:16).</p>`; return; }
    const tone = { PENDING: "warn", TRIGGERED: "ok", CANCELLED: "", SKIPPED: "", TARGET: "ok", SL: "err", TIME_EXIT: "" };
    box.innerHTML = `<div class="table-wrap"><table class="signals">
      <tr><th>Date · candle</th><th>Status</th><th>Trade</th><th>Trigger</th><th>SL</th><th>Target</th><th>R</th><th>Lots · risk</th></tr>
      ${list.map((s) => `<tr>
        <td>${esc(fmtDay(s.date))}<br><span class="hint">${esc(s.b_time)} candle</span></td>
        <td><span class="pill ${tone[s.status] ?? ""}">${esc(s.status)}</span></td>
        <td>${s.strike ? `${num(s.strike, 0)} ${esc(s.side)}<br><span class="hint">${esc(s.expiry ?? "")}</span>` : esc(s.side)}</td>
        <td>${num(s.trigger)}</td><td>${num(s.sl)}</td><td>${num(s.target)}</td><td>${num(s.r)}</td>
        <td>${s.lots != null ? `${s.lots} · ₹${num(s.risk_rs, 0)}` : "–"}</td></tr>
        ${s.reason || s.exit_reason ? `<tr class="reason"><td colspan="8">${esc(s.exit_reason ?? s.reason)}${s.pnl_rs != null
          ? ` · premium ₹${num(s.entry_premium)} → ₹${num(s.exit_premium)} · <b class="${s.pnl_rs >= 0 ? "up" : "down"}">${rupee(s.pnl_rs)}</b>` : ""}</td></tr>` : ""}`).join("")}
    </table></div>`;
  } catch (e) {
    box.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}
$("btn-sig-refresh").onclick = loadSignals;

// =====================================================================
// SIGNAL DESK (step 3b): today's alerts with live status, the month, history, "Practise this"
// =====================================================================
const SDK = { target: 30, stop: 20, exit: "15:15" }; // same as SIG in supabase/functions/_shared/signals.ts
const SD_DONE = ["HIT", "MISS", "TIME"];
const SD = { today: [], c1: new Map(), opt: new Map(), date: null, timer: null, paint: false, open: false, all: [] };
const sdArrow = (d) => (d === "LONG" ? "↑" : "↓");
const sdLabel = (a) => `${a.setup === "PDHL" ? a.level : `★${a.kind}`}${sdArrow(a.dir)}`;
const sdPts = (p) => `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.round(Math.abs(p ?? 0))} pts`;
/** Result of an alert: final from the database after 15:33, else worked out live from today's Nifty 1-min candles (same rule as trackIndex). */
function sdTrack(a) {
  if (SD_DONE.includes(a.status)) return { status: a.status, pts: a.pts ?? 0, at: a.exit_time, final: true };
  if (a.date !== SD.date || !SD.c1.size) return { status: a.date === istToday() && istHm() < SDK.exit ? "RUNNING" : "OPEN", pts: null };
  const sg = a.dir === "LONG" ? 1 : -1, tp = a.close + sg * SDK.target, sl = a.close - sg * SDK.stop;
  let last = null;
  for (const m of [...SD.c1.keys()].sort()) {
    if (m < a.time) continue;
    if (m >= SDK.exit) break;
    const k = SD.c1.get(m); last = k;
    if (sg > 0 ? k.l <= sl : k.h >= sl) return { status: "MISS", pts: -SDK.stop, at: m };
    if (sg > 0 ? k.h >= tp : k.l <= tp) return { status: "HIT", pts: SDK.target, at: m };
  }
  const pts = last ? Math.round(sg * (last.c - a.close) * 100) / 100 : 0;
  return a.date === istToday() && istHm() < SDK.exit ? { status: "RUNNING", pts } : { status: "TIME", pts, at: SDK.exit };
}
const sdTone = { HIT: "ok", MISS: "err", TIME: "", RUNNING: "warn", OPEN: "" };
function sdCard(a) {
  const r = sdTrack(a), up = a.dir === "LONG", F = (x) => num(x, 0);
  const why = a.setup === "PDHL" ? `close ${F(a.close)} ${up ? "above" : "below"} ${esc(a.level)} ${F(a.level_price)}` : `at ${esc(a.level)} ${F(a.level_price)} · close ${F(a.close)}`;
  const ltp = SD.opt.get(a.option_key);
  const opt = a.opt_pnl != null ? a.opt_pnl : r.status === "RUNNING" && ltp && a.option_ltp && a.lot_size ? Math.round((ltp - a.option_ltp) * a.lot_size - 60) : null;
  const pos = Math.max(0, Math.min(100, (((r.pts ?? 0) + SDK.stop) / (SDK.target + SDK.stop)) * 100));
  const canPractise = r.status === "RUNNING" && a.option_key;
  return `<div class="sd-card ${up ? "long" : "short"}">
    <div class="h"><b>${esc(a.kind)} ${sdArrow(a.dir)}</b><span class="pill ${sdTone[r.status] ?? ""}">${r.status === "RUNNING" ? "running" : esc(r.status)}${r.final || r.status === "OPEN" ? "" : r.status !== "RUNNING" ? " · live" : ""}</span></div>
    <div class="d">${esc(a.time)} candle · ${why} · bias ${esc(a.morning ?? "–")} · ${a.practice_only ? "🔒 practice only" : a.sent ? "sent" : "not sent (5/day limit)"}</div>
    ${a.strike ? `<div class="d">NIFTY ${F(a.strike)} ${esc(a.option_type)} at ₹${num(a.option_ltp)}${a.lot_size ? ` · lot ${a.lot_size}` : ""}${ltp && r.status === "RUNNING" ? ` · now ₹${num(ltp)}` : ""}</div>` : ""}
    <div class="st ${r.pts > 0 ? "up" : r.pts < 0 ? "down" : ""}">${r.pts == null ? (r.status === "RUNNING" ? "running · live status loads with the Nifty feed" : "result after 15:33") : r.status === "RUNNING" ? `${sdPts(r.pts)} · target +${SDK.target} / stop −${SDK.stop}` : `${sdPts(r.pts)}${r.at ? ` at ${esc(r.at)}` : ""}`}${opt != null ? ` · option ${rs(opt)}` : ""}</div>
    ${r.status === "RUNNING" && r.pts != null ? `<div class="sd-bar" title="−${SDK.stop} … +${SDK.target} points"><i style="left:${pos}%"></i></div>` : ""}
    ${canPractise ? `<button class="sd-practise" data-id="${a.id}">Practise this</button>` : ""}
  </div>`;
}
function sdPaint() {
  $("sd-today").innerHTML = SD.today.length ? `<div class="sd-cards">${SD.today.slice().reverse().map(sdCard).join("")}</div>`
    : `<p class="hint">No alert yet today. The desk checks after every 15-min candle; alerts come from candles closing 10:00–13:45, only with the 09:20 bias.</p>`;
  document.querySelectorAll(".sd-practise").forEach((b) => (b.onclick = () => practiseAlert(SD.today.find((a) => a.id === +b.dataset.id))));
  $("sd-live").textContent = SD.today.some((a) => sdTrack(a).status === "RUNNING") ? `live · ${istHm()}` : "";
}
function sdTick(t) {
  if (!SD.open || SD.date !== istToday()) return;
  if (t.key === NIFTY_KEY) {
    const m = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t.ltt));
    const k = SD.c1.get(m);
    SD.c1.set(m, k ? { h: Math.max(k.h, t.ltp), l: Math.min(k.l, t.ltp), c: t.ltp } : { h: t.ltp, l: t.ltp, c: t.ltp });
  } else if (SD.today.some((a) => a.option_key === t.key)) SD.opt.set(t.key, t.ltp);
  else return;
  if (!SD.paint) { SD.paint = true; setTimeout(() => { SD.paint = false; if (SD.open) sdPaint(); }, 1000); }
}
async function sdToday() {
  const today = istToday();
  SD.today = await rows(sb.from("signal_alerts").select("*").eq("date", today).order("time"));
  const open = SD.today.filter((a) => !SD_DONE.includes(a.status));
  if (open.length && (SD.date !== today || !SD.c1.size)) {
    try {
      const r = await trader("chart", { key: NIFTY_KEY, days: 1 });
      SD.c1 = new Map((r.candles ?? []).filter((c) => c.t.slice(0, 10) === today).map((c) => [c.t.slice(11, 16), { h: c.h, l: c.l, c: c.c }]));
    } catch (e) { console.warn(e); }
  }
  SD.date = today;
  if (open.length && marketOpen()) feed.subscribe([NIFTY_KEY], "full"), feed.subscribe(open.map((a) => a.option_key).filter(Boolean), "ltpc");
  sdPaint();
}
async function sdOpen() {
  SD.open = true;
  try { await sdToday(); } catch (e) { $("sd-today").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  sdMonth();
  sdStop(true);
  SD.timer = setInterval(() => { if (!document.hidden && marketOpen()) sdToday().catch(console.warn); }, 60_000); // new alerts come at most every 15 min
}
function sdStop(keepOpen = false) { if (SD.timer) clearInterval(SD.timer); SD.timer = null; if (!keepOpen) SD.open = false; }
async function sdMonth() {
  try {
    const today = istToday(), m0 = today.slice(0, 8) + "01";
    const all = await rows(sb.from("signal_alerts").select("*").gte("date", shiftDate(today, -120)).order("date", { ascending: false }).order("time", { ascending: false }).limit(300));
    SD.all = all;
    const mon = all.filter((a) => a.date >= m0), done = mon.filter((a) => SD_DONE.includes(a.status)), hit = done.filter((a) => a.status === "HIT").length;
    const pts = done.reduce((x, a) => x + (a.pts ?? 0), 0), opt = done.reduce((x, a) => x + (a.opt_pnl ?? 0), 0);
    const kpi = (l, v, c = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b></div>`;
    $("sd-month").innerHTML = [kpi("Alerts", `${mon.length}`), kpi("Hit rate", done.length ? `${Math.round((hit / done.length) * 100)}%` : "–", done.length && hit / done.length >= 0.4 ? "up" : ""),
      kpi("Points", done.length ? sdPts(pts) : "–", pts >= 0 ? "up" : "down"), kpi("Option (1 lot)", done.length ? rs(opt) : "–", opt >= 0 ? "up" : "down"),
      kpi("Sent · practice only", `${mon.filter((a) => a.sent).length} · ${mon.filter((a) => a.practice_only).length}`)].join("");
    const by = new Map();
    for (const a of done) { const k = by.get(a.kind) ?? { n: 0, hit: 0 }; k.n++; if (a.status === "HIT") k.hit++; by.set(a.kind, k); }
    $("sd-kinds").textContent = by.size ? `By setup: ${[...by].map(([k, v]) => `${k} ${v.hit}/${v.n}`).join(" · ")} · break-even ≈ 40% hit` : "Break-even is about 40% hit (+30 / −20 points).";
    const kinds = [...new Set(all.map((a) => a.kind))].sort(), cur = $("sd-filter").value;
    $("sd-filter").innerHTML = `<option value="">All setups</option>${kinds.map((k) => `<option ${k === cur ? "selected" : ""}>${esc(k)}</option>`).join("")}`;
    sdHistory();
  } catch (e) { $("sd-month").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
function sdHistory() {
  const f = $("sd-filter").value, list = SD.all.filter((a) => a.date < istToday() && (!f || a.kind === f)).slice(0, 80);
  $("sd-history").innerHTML = list.length ? `<div class="table-wrap"><table class="signals">
    <tr><th>Date · candle</th><th>Setup</th><th>Level</th><th>Result</th><th>Points</th><th>Option</th></tr>
    ${list.map((a) => `<tr><td>${esc(fmtDay(a.date))}<br><span class="hint">${esc(a.time)}${a.practice_only ? " · practice" : ""}</span></td>
      <td>${esc(a.kind)} ${sdArrow(a.dir)}</td><td>${esc(a.level ?? "")} ${num(a.level_price, 0)}</td>
      <td><span class="pill ${sdTone[a.status] ?? ""}">${esc(a.status)}</span>${a.exit_time ? `<br><span class="hint">${esc(a.exit_time)}</span>` : ""}</td>
      <td class="${(a.pts ?? 0) >= 0 ? "up" : "down"}">${a.pts != null ? sdPts(a.pts) : "–"}</td>
      <td class="${(a.opt_pnl ?? 0) >= 0 ? "up" : "down"}">${a.opt_pnl != null ? rs(a.opt_pnl) : "–"}</td></tr>`).join("")}
  </table></div>` : `<p class="hint">No earlier alerts${f ? " for this setup" : ""} yet — the Signal Desk went live on 2 Dec 2026.</p>`;
}
$("sd-filter").onchange = sdHistory;
$("btn-sd-refresh").onclick = () => { sdToday().catch((e) => ($("sd-today").innerHTML = `<p class="error">${esc(e.message)}</p>`)); sdMonth(); };

/** "Practise this": open the Practice Desk on NIFTY with the alert's option chosen. You still press Buy yourself (paper only). */
function practiseAlert(a) {
  if (!a) return;
  P.guide = a; P.pendingAlert = a;
  showTab("practice");
}
async function applyAlert() {
  const a = P.pendingAlert; P.pendingAlert = null;
  if (P.u !== "NIFTY") { P.u = "NIFTY"; $("p-u").value = "NIFTY"; await loadExpiries(); }
  try {
    const exp = (await config("instruments"))?.trade_expiry;
    if (exp && [...$("p-exp").options].some((o) => o.value === exp)) { P.expiry = exp; $("p-exp").value = exp; }
  } catch (e) { console.warn(e); }
  if (a.option_key) {
    P.sel = { key: a.option_key, strike: a.strike, side: a.option_type, ltp: SD.opt.get(a.option_key) ?? a.option_ltp };
    feed.subscribe([a.option_key], "ltpc");
  }
  renderTicket();
  $("p-msg").textContent = `📡 ${a.kind} ${sdArrow(a.dir)} · ${a.time} candle — NIFTY ${num(a.strike, 0)} ${a.option_type} chosen (alert price ₹${num(a.option_ltp)}). Set lots, SL and target if you want, then press Buy. Paper only.`;
  PC.key = null; // redraw the chart with the alert's lines
}

// ---------- results (Phase 4)
const rupee = (x) => `${x < 0 ? "−" : "+"}₹${Math.round(Math.abs(x)).toLocaleString("en-IN")}`;
const CLOSED = ["TARGET", "SL", "TIME_EXIT"];
async function loadResults() {
  const kp = $("res-kpis"), tb = $("res-trades");
  try {
    const cfg = await rows(sb.from("app_config").select("value").eq("key", "settings"));
    const st = cfg[0]?.value ?? {};
    const start = st.paper_start ?? "2000-01-01";
    $("res-cost").textContent = `₹${st.cost_per_trade ?? 60}`;
    const trades = await rows(sb.from("signals").select("*").in("status", CLOSED).gte("date", start)
      .order("date", { ascending: true }).order("id", { ascending: true }));
    let run = 0, peak = 0, dd = 0;
    const byDay = {};
    for (const t of trades) {
      run += t.pnl_rs ?? 0; peak = Math.max(peak, run); dd = Math.min(dd, run - peak);
      t._run = run; byDay[t.date] = (byDay[t.date] ?? 0) + (t.pnl_rs ?? 0);
    }
    const wins = trades.filter((t) => (t.pnl_rs ?? 0) > 0).length;
    const days = Object.values(byDay);
    const kpi = (label, value, cls = "") => `<div class="kpi"><span>${label}</span><b class="${cls}">${value}</b></div>`;
    kp.innerHTML = [
      kpi("Paper since", esc(fmtDay(start))),
      kpi("Trades", trades.length),
      kpi("Winners", trades.length ? `${wins} (${Math.round((wins / trades.length) * 100)}%)` : "–"),
      kpi("Total P&L", trades.length ? rupee(run) : "–", run >= 0 ? "up" : "down"),
      kpi("Avg per trade", trades.length ? rupee(run / trades.length) : "–"),
      kpi("Worst day", days.length ? rupee(Math.min(...days)) : "–"),
      kpi("Biggest fall from peak", trades.length ? rupee(dd) : "–"),
      kpi("Daily loss limit", st.daily_loss_limit_rs ? `₹${num(st.daily_loss_limit_rs, 0)}` : "off"),
    ].join("");
    tb.innerHTML = trades.length ? `<div class="table-wrap"><table class="signals">
      <tr><th>Date · candle</th><th>Trade</th><th>Result</th><th>Premium</th><th>P&L</th><th>Running</th></tr>
      ${trades.slice().reverse().map((t) => `<tr>
        <td>${esc(fmtDay(t.date))}<br><span class="hint">${esc(t.b_time)} candle</span></td>
        <td>${num(t.strike, 0)} ${esc(t.side)}<br><span class="hint">${t.lots} lot · ${esc(t.expiry ?? "")}</span></td>
        <td><span class="pill ${t.status === "TARGET" ? "ok" : t.status === "SL" ? "err" : ""}">${esc(t.status)}</span>
          <br><span class="hint">${esc(t.exit_reason ?? "")}</span></td>
        <td>₹${num(t.entry_premium)} → ₹${num(t.exit_premium)}</td>
        <td class="${(t.pnl_rs ?? 0) >= 0 ? "up" : "down"}"><b>${rupee(t.pnl_rs ?? 0)}</b></td>
        <td>${rupee(t._run)}</td></tr>`).join("")}
    </table></div>` : `<p class="hint">No closed paper trades yet. Trades appear here after they hit the SL, the target, or the 15:15 exit.</p>`;

  } catch (e) {
    kp.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}
$("btn-res-refresh").onclick = loadResults;

// ---------- practice (paper) trading + real-account watcher. Paper only: no real orders anywhere.
async function trader(action, extra = {}) {
  const { data, error } = await sb.functions.invoke("trader", { body: { action, ...extra } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return data;
}
const P = { u: "NIFTY", expiry: null, lot: 0, sel: null, timer: null, unders: null, busy: false, last: 0, hasOpen: false, ladder: new Map(), trades: [] };
const PC = { chart: null, key: null, src: store.get("pc-src", "idx"), tf: Number(store.get("pc-tf", 1)) };
segInit("pc-src", "src", PC.src, (v) => { PC.src = v; store.set("pc-src", v); pcLoad(); });
segInit("pc-tf", "tf", PC.tf, (v) => { PC.tf = +v; store.set("pc-tf", v); PC.chart?.setTf(PC.tf); });
async function pcLoad(force = false) {
  if (P.closed) return pcLoadClosed();
  if (!window.LightweightCharts || !P.unders) return;
  const idx = P.unders[P.u]?.key, key = PC.src === "opt" && P.sel ? P.sel.key : idx;
  if (!key || (key === PC.key && !force && PC.chart)) return pcTrades();
  $("pc-msg").textContent = PC.src === "opt" && !P.sel ? "Tap a CE or PE price below to chart that option." : "";
  try {
    const r = await trader("chart", { key, days: 1 });
    if (!PC.chart) PC.chart = new LiveChart($("pc-chart"), { tf: PC.tf, ema: false });
    if (PC.key && PC.key !== key && PC.key !== NIFTY_KEY && !P.ladder.has(PC.key)) feed.unsubscribe([PC.key]);
    PC.key = key;
    PC.chart.setCandles(r.candles ?? []);
    feed.subscribe([key], "full");
    $("pc-title").textContent = key === idx ? `${P.u} · index` : `${P.u} ${num(P.sel.strike, 0)} ${P.sel.side} · option`;
    pcTrades();
  } catch (e) { $("pc-msg").textContent = `Chart unavailable: ${e.message}`; }
}
function pcTrades() {
  if (!PC.chart) return;
  if (P.closed) { PC.chart.drawTrade(null); PC.chart.drawGuide(null); PC.chart.setMarkers(P.review ?? []); return; }
  const mine = P.trades.filter((t) => t.instrument_key === PC.key);
  const open = mine.find((t) => t.status === "OPEN");
  PC.chart.drawTrade(open ? { entry: open.entry_price, sl: open.sl_price, target: open.target_price, trailing: open.trail && open.sl_price !== open.entry_price - open.sl_pts } : null);
  // Signal Desk alerts (today) on the Nifty index chart, or on the chart of the option an alert suggested
  const sig = (P.sig ?? []).filter((a) => PC.key === NIFTY_KEY || (a.option_key && a.option_key === PC.key));
  PC.chart.setMarkers([...mine.flatMap((t) => [{ time: t.entry_at, text: "Buy", kind: "buy" },
    t.exit_at && { time: t.exit_at, text: t.status, kind: (t.pnl_rs ?? 0) >= 0 ? "win" : "loss" }].filter(Boolean)),
    ...sig.flatMap((a) => { const r = sdTrack(a); return [{ time: `${a.date}T${a.time}`, text: sdLabel(a), kind: a.dir === "LONG" ? "buy" : "sell" },
      r.at && { time: `${a.date}T${r.at}`, text: r.status, kind: r.status === "HIT" ? "win" : r.status === "MISS" ? "loss" : "exit" }].filter(Boolean); })]);
  const g = P.guide && P.guide.date === istToday() ? P.guide : null, sg = g?.dir === "LONG" ? 1 : -1;
  PC.chart.drawGuide(!g ? null : PC.key === NIFTY_KEY ? { entry: g.close, target: g.close + sg * SDK.target, stop: g.close - sg * SDK.stop, label: sdLabel(g) }
    : g.option_key === PC.key && g.option_ltp ? { entry: g.option_ltp, label: "Alert price" } : null);
}
let ladderPaint = false;
function ladderTick(t) {
  const btns = P.ladder.get(t.key);
  if (btns) for (const b of btns) { b.textContent = num(t.ltp); b.dataset.l = t.ltp; }
  if (P.sel && t.key === P.sel.key) { P.sel.ltp = t.ltp; if (!ladderPaint) { ladderPaint = true; requestAnimationFrame(() => { ladderPaint = false; renderTicket(); }); } }
  if (P.unders && t.key === P.unders[P.u]?.key) $("p-spot").textContent = `${P.u} ${num(t.ltp)} · lot ${P.lot} · live`;
}
const istHm = () => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
const marketOpen = () => { const d = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }); const t = istHm(); return !["Sat", "Sun"].includes(d) && t >= "09:15" && t <= "15:30"; };
const rs = (x) => `${x < 0 ? "−" : x > 0 ? "+" : ""}₹${Math.round(Math.abs(x)).toLocaleString("en-IN")}`;

/** Market closed (before 09:15, after 15:30, weekends, NSE holidays): the desk shows the last session for review. */
async function practiceIsClosed() {
  if (!marketOpen()) return true;
  try { return ((await config("holidays"))?.dates ?? []).includes(istToday()); } catch { return false; }
}
async function practiceOpen() {
  protectRefresh();
  P.closed = await practiceIsClosed();
  if (P.closed) return practiceClosed();
  if (P.review) { P.review = null; PC.key = null; $("pc-msg").textContent = ""; } // closed → open: reload the live chart
  try {
    if (!P.unders) {
      P.unders = await trader("underlyings");
      $("p-u").innerHTML = Object.keys(P.unders).map((k) => `<option ${k === P.u ? "selected" : ""}>${k}</option>`).join("");
      await loadExpiries();
    } else if (!P.expiry) await loadExpiries(); // first open was while the market was closed
    try { P.sig = await rows(sb.from("signal_alerts").select("*").eq("date", istToday()).order("time")); } catch (e) { console.warn(e); }
    if (P.pendingAlert) await applyAlert();
    await practiceRefresh();
  } catch (e) { $("p-msg").textContent = e.message; }
  pcLoad();
  practiceStop();
  // prices stream from the live feed; the server is asked for the chain/state every 5 s with an open trade, else every 30 s
  P.timer = setInterval(() => {
    if (document.hidden || !marketOpen()) return;
    if (P.closed) return practiceOpen(); // 09:15: back to the live desk
    if (Date.now() - P.last >= (P.hasOpen ? 5000 : 30000)) practiceRefresh();
  }, 2500);
}
// ---------- Practice Desk while the market is closed: the last session's chart with review markers (owner, 2 Dec 2026)
async function practiceClosed() {
  practiceStop();
  P.sel = null; P.pendingAlert = null; P.guide = null; renderTicket();
  $("p-sel").textContent = "Paper trades open at 09:15.";
  const wk = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" });
  $("p-spot").textContent = "Market closed";
  $("p-ladder").innerHTML = `<div class="closed-note"><b>Market closed</b><span>${!["Sat", "Sun"].includes(wk) && istHm() < "09:15" ? "Opens today at 09:15." : "Opens next trading day at 09:15."}
    Paper trades 09:15–15:15. The chart shows the last session with your practice trades and the Signal Desk alerts for review.</span></div>`;
  try {
    if (!P.unders) {
      P.unders = await trader("underlyings");
      $("p-u").innerHTML = Object.keys(P.unders).map((k) => `<option ${k === P.u ? "selected" : ""}>${k}</option>`).join("");
    }
  } catch (e) { console.warn(e); }
  if (!$("p-exp").options.length) $("p-exp").innerHTML = `<option value="">–</option>`;
  try { renderPracticeState(await trader("state")); } catch (e) { $("p-msg").textContent = ""; }
  await pcLoadClosed();
  // check every 30 s whether the market has opened
  P.timer = setInterval(() => { if (!document.hidden && marketOpen()) practiceOpen(); }, 30_000);
}
async function pcLoadClosed() {
  if (!window.LightweightCharts) return;
  const today = istToday(), wk = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" });
  const want = P.unders?.[P.u]?.key ?? NIFTY_KEY;
  let key = want, day = null, candles = [], note = PC.src === "opt" ? "Option charts are live-only — showing the index. " : "";
  const fromUpstox = async (k) => {
    const r = await trader("chart", { key: k, days: 1 }), c = r.candles ?? [];
    const last = c.length ? c[c.length - 1].t.slice(0, 10) : null;
    return last ? { day: last, candles: c.filter((x) => x.t.slice(0, 10) === last) } : null;
  };
  try {
    if (want === NIFTY_KEY) {
      const row = await one(sb.from("candles_1m").select("date,candles").lte("date", today).order("date", { ascending: false }).limit(1));
      if (row) { day = row.date; candles = row.candles; }
      // after today's close, before the evening save: today's candles from Upstox (only while logged in)
      if (day !== today && !["Sat", "Sun"].includes(wk) && istHm() >= "15:30") { try { const u = await fromUpstox(NIFTY_KEY); if (u && u.day > (day ?? "")) ({ day, candles } = u); } catch { /* not logged in */ } }
    } else {
      try { ({ day, candles } = (await fromUpstox(want)) ?? {}); } catch { /* not logged in */ }
      if (!day) {
        const row = await one(sb.from("candles_1m").select("date,candles").lte("date", today).order("date", { ascending: false }).limit(1));
        if (row) { day = row.date; candles = row.candles; key = NIFTY_KEY; note += `${P.u} needs the Upstox login — showing Nifty. `; }
      }
    }
  } catch (e) { $("pc-msg").textContent = `Chart unavailable: ${e.message}`; return; }
  if (!day || !candles?.length) { $("pc-msg").textContent = "No saved session to show yet."; return; }
  if (!PC.chart) { $("pc-chart").innerHTML = ""; PC.chart = new LiveChart($("pc-chart"), { tf: PC.tf, ema: false }); }
  PC.key = key;
  PC.chart.setCandles(candles.map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c })));
  const name = key === NIFTY_KEY ? "NIFTY" : P.u;
  $("pc-title").textContent = `${name} · last session · ${fmtDay(day)}`;
  // review markers: that day's practice trades on this index, and (Nifty) that day's Signal Desk alerts
  const review = [];
  try {
    const tr = await rows(sb.from("practice_trades").select("underlying,strike,side,entry_at,exit_at,status,pnl_rs").eq("date", day).order("id"));
    for (const t of tr.filter((t) => t.underlying === name)) {
      review.push({ time: t.entry_at, text: `Buy ${num(t.strike, 0)}${t.side}`, kind: "buy" });
      if (t.exit_at) review.push({ time: t.exit_at, text: t.pnl_rs != null ? rs(t.pnl_rs) : t.status, kind: (t.pnl_rs ?? 0) >= 0 ? "win" : "loss" });
    }
    if (key === NIFTY_KEY) {
      const al = await rows(sb.from("signal_alerts").select("*").eq("date", day).order("time"));
      for (const a of al) {
        review.push({ time: `${a.date}T${a.time}`, text: sdLabel(a), kind: a.dir === "LONG" ? "buy" : "sell" });
        if (SD_DONE.includes(a.status) && a.exit_time) review.push({ time: `${a.date}T${a.exit_time}`, text: `${a.status} ${sdPts(a.pts)}`, kind: a.status === "HIT" ? "win" : a.status === "MISS" ? "loss" : "exit" });
      }
    }
  } catch (e) { console.warn(e); }
  P.review = review;
  $("pc-msg").textContent = `${note}Market closed — reviewing ${fmtDay(day)}${review.length ? "" : " (no practice trades or alerts that day)"}. Live chart returns at 09:15.`;
  pcTrades();
}
function practiceStop() { if (P.timer) clearInterval(P.timer); P.timer = null; }
async function loadExpiries() {
  const r = await trader("expiries", { u: P.u });
  P.expiry = r.expiries[0] ?? null; P.lot = r.lot_size;
  $("p-exp").innerHTML = r.expiries.map((e) => `<option value="${e}">${esc(fmtDay(e))}</option>`).join("");
  P.sel = null; renderTicket(); // target / SL start empty: optional on the Practice Desk
}
async function practiceRefresh() {
  if (P.busy || !P.expiry) return;
  P.busy = true; P.last = Date.now();
  try {
    const r = await trader("chain", { u: P.u, expiry: P.expiry });
    $("p-spot").textContent = `${P.u} ${num(r.spot)} · lot ${P.lot} · updated ${istHm()}`;
    const atm = r.rows.reduce((a, x) => (Math.abs(x.strike - r.spot) < Math.abs(a.strike - r.spot) ? x : a), r.rows[0] ?? { strike: 0 });
    $("p-ladder").innerHTML = `<div class="table-wrap"><table class="signals ladder-p"><tr><th>CE</th><th>Strike</th><th>PE</th></tr>
      ${r.rows.map((x) => `<tr class="${x.strike === atm.strike ? "atm" : ""}">
        <td><button class="ltp" data-k="${esc(x.ce.key)}" data-s="${x.strike}" data-t="CE" data-l="${x.ce.ltp ?? ""}">${num(x.ce.ltp)}</button></td>
        <td><b>${num(x.strike, 0)}</b></td>
        <td><button class="ltp" data-k="${esc(x.pe.key)}" data-s="${x.strike}" data-t="PE" data-l="${x.pe.ltp ?? ""}">${num(x.pe.ltp)}</button></td></tr>`).join("")}
    </table></div>`;
    // when the ladder scrolls in its own box (iPad / laptop layout), keep the at-the-money strike in view once per expiry
    const box = $("p-ladder"), atmRow = box.querySelector("tr.atm");
    if (atmRow && box.scrollHeight > box.clientHeight + 4 && P.centered !== `${P.u}@${P.expiry}`) {
      box.scrollTop = Math.max(0, atmRow.offsetTop - (box.clientHeight - atmRow.offsetHeight) / 2);
      P.centered = `${P.u}@${P.expiry}`;
    }
    const keys = new Map();
    document.querySelectorAll("#p-ladder .ltp").forEach((b) => {
      if (b.dataset.k) keys.set(b.dataset.k, [...(keys.get(b.dataset.k) ?? []), b]);
      b.onclick = () => { P.sel = { key: b.dataset.k, strike: +b.dataset.s, side: b.dataset.t, ltp: +b.dataset.l }; renderTicket(); if (PC.src === "opt") pcLoad(); };
    });
    const gone = [...P.ladder.keys()].filter((k) => !keys.has(k) && k !== PC.key && k !== P.sel?.key);
    if (gone.length) feed.unsubscribe(gone);
    P.ladder = keys;
    feed.subscribe([...keys.keys(), P.unders[P.u].key, ...(P.sel ? [P.sel.key] : [])], "ltpc");
    if (P.sel) { const row = r.rows.find((x) => x.ce.key === P.sel.key || x.pe.key === P.sel.key); if (row) P.sel.ltp = (P.sel.side === "CE" ? row.ce : row.pe).ltp; renderTicket(); }
    renderPracticeState(r.state);
  } catch (e) { $("p-msg").textContent = e.message; }
  finally { P.busy = false; }
}
function renderTicket() {
  const lots = +$("p-lots").value || 1, sl = +$("p-sl").value, tgt = +$("p-tgt").value, qty = lots * (P.lot || 0);
  $("p-buy").disabled = !P.sel;
  $("p-sel").innerHTML = P.sel ? `<b>${P.u} ${num(P.sel.strike, 0)} ${P.sel.side}</b> · ${esc(fmtDay(P.expiry))} · live ₹${num(P.sel.ltp)}` : "Tap a CE or PE price above to choose a contract.";
  $("p-preview").textContent = P.sel
    ? [`Qty ${qty} · needs ≈ ₹${Math.round(P.sel.ltp * qty).toLocaleString("en-IN")}`,
       sl > 0 ? `SL ₹${num(P.sel.ltp - sl)} (risk ≈ ₹${Math.round(sl * qty + 60).toLocaleString("en-IN")})` : "no SL",
       tgt > 0 ? `Target ₹${num(P.sel.ltp + tgt)} (≈ +₹${Math.round(tgt * qty).toLocaleString("en-IN")})` : "no target",
       sl > 0 && $("p-trail").checked ? "trailing on" : ""].filter(Boolean).join(" · ") : "";
}
["p-lots", "p-sl", "p-tgt", "p-trail"].forEach((id) => ($(id).oninput = renderTicket));
$("p-u").onchange = async () => { P.u = $("p-u").value; P.sel = null; if (P.closed) return pcLoad(); await loadExpiries(); practiceRefresh(); pcLoad(); };
$("p-exp").onchange = () => { P.expiry = $("p-exp").value; P.sel = null; renderTicket(); practiceRefresh(); if (PC.src === "opt") pcLoad(); };
$("p-refresh").onclick = practiceRefresh;
$("p-buy").onclick = async () => {
  if (!P.sel) return;
  $("p-buy").disabled = true; $("p-msg").textContent = "Placing paper trade…";
  try {
    const st = await trader("place", { u: P.u, key: P.sel.key, lots: +$("p-lots").value, tgt_pts: +$("p-tgt").value || 0, sl_pts: +$("p-sl").value || 0, trail: $("p-trail").checked });
    $("p-msg").textContent = "📝 Paper trade opened."; renderPracticeState(st);
  } catch (e) { $("p-msg").textContent = `⛔ ${e.message}`; }
  finally { renderTicket(); }
};
function renderPracticeState(st) {
  P.trades = st.trades ?? []; P.hasOpen = P.trades.some((t) => t.status === "OPEN"); pcTrades();
  const kpi = (l, v, c = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b></div>`;
  const ac = st.account ?? { balance: 0, available: 0, in_use: 0 }, cap = st.rules?.capital ?? 50000;
  $("p-kpis").innerHTML = [
    kpi("Paper balance", `₹${num(ac.balance, 0)}`, ac.balance >= cap ? "up" : "down"),
    kpi("Available", `₹${num(ac.available, 0)}`),
    kpi("P&L today", rs(st.realised), st.realised >= 0 ? "up" : "down"),
    kpi("Trades today", `${st.trades.length}`),
  ].join("");
  $("p-blocked").classList.toggle("hidden", !st.blocked);
  $("p-blocked").textContent = st.blocked ? `🔒 ${st.blocked}` : "";
  const label = { OPEN: "warn", TARGET: "ok", CAP: "ok", TRAIL: "ok", BREAKEVEN: "", SL: "err", MANUAL: "", TIME: "" };
  $("p-trades").innerHTML = st.trades.length ? `<div class="table-wrap"><table class="signals">
    <tr><th>Contract</th><th>Status</th><th>Entry</th><th>LTP / exit</th><th>SL · target</th><th>P&amp;L</th><th></th></tr>
    ${st.trades.slice().reverse().map((t) => {
      const px = t.status === "OPEN" ? t.last_price : t.exit_price;
      const pnl = t.status === "OPEN" ? (t.last_price - t.entry_price) * t.qty : t.pnl_rs;
      return `<tr><td>${esc(t.symbol ?? "")}<br><span class="hint">${t.lots} lot · ${new Date(t.entry_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false })}${t.trail ? " · trail" : ""}</span></td>
        <td><span class="pill ${label[t.status] ?? ""}">${esc(t.status)}</span></td><td>₹${num(t.entry_price)}</td><td>₹${num(px)}</td>
        <td>₹${num(t.sl_price)} · ₹${num(t.target_price)}</td><td class="${pnl >= 0 ? "up" : "down"}"><b>${rs(pnl)}</b></td>
        <td>${t.status === "OPEN" ? `<button class="p-close" data-id="${t.id}">Close</button>` : ""}</td></tr>`;
    }).join("")}</table></div>` : `<p class="hint">No practice trades today.</p>`;
  document.querySelectorAll(".p-close").forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { renderPracticeState(await trader("close", { id: +b.dataset.id })); } catch (e) { $("p-msg").textContent = e.message; }
  }));
  const g = st.guard ?? {}, day = g.day && g.day.date === st.date ? g.day : null, lim = { ...GUARD_DEFAULTS, ...(g.limits ?? {}) };
  const locked = Boolean(g.lock) || day?.locked_by_app;
  const R = (x) => `₹${num(x, 0)}`;
  $("g-rules-text").innerHTML = `Rules on your real Upstox account: −${R(lim.loss_limit)} daily loss cap · −${R(lim.trade_stop)} per-trade stop · max ${lim.max_trades} trades a day ·
    from +${R(lim.target)} the day keeps ${Math.round(lim.floor_pct * 100)}% of its best P&amp;L (no profit cap) · after a good day the cap tightens to ${Math.round((lim.good_pct ?? 0.5) * 100)}% of that profit ·
    month locks at +${R(lim.month_target ?? 15000)}${lim.mfloor_start ? `, and once the month has closed a day at +${R(lim.mfloor_start)} it keeps at least ${R(lim.mfloor_min)} or ${Math.round((lim.mfloor_pct ?? 0.7) * 100)}% of its best close` : ""}.
    <a href="#" class="go-settings">Change in Settings</a>`;
  document.querySelectorAll(".go-settings").forEach((a) => (a.onclick = (e) => { e.preventDefault(); showTab("settings"); }));
  $("g-status").className = `pill ${locked ? "err" : "ok"}`;
  $("g-status").textContent = locked ? "🔒 F&O locked" : "🟢 watching";
  $("g-kpis").innerHTML = [
    kpi("Real P&L today", day ? rs(day.pnl ?? 0) : "–", (day?.pnl ?? 0) >= 0 ? "up" : "down"),
    kpi("Loss cap today", `−₹${num(day?.cap ?? lim.loss_limit, 0)}${day?.cap != null && day.cap < lim.loss_limit ? " (good-day rule)" : ""}`),
    kpi("Trades today", `${day?.trades ?? 0} / ${lim.max_trades}`),
    kpi("Best today", day ? rs(day.peak ?? 0) : "–", (day?.peak ?? 0) > 0 ? "up" : ""),
    kpi("Profit floor", day?.floor != null ? `+₹${num(day.floor, 0)}` : `from +₹${num(lim.target, 0)}`),
    kpi("Month so far", day?.mtd != null ? `${rs(Math.round(day.mtd + (day.pnl ?? 0)))} / +₹${num(lim.month_target ?? 15000, 0)}` : "–",
      day?.mtd != null && day.mtd + (day.pnl ?? 0) < 0 ? "down" : "up"),
    kpi("Month floor", day?.mfloor != null ? `+₹${num(day.mfloor, 0)} (best close +₹${num(day.mbest, 0)})` : `starts at +₹${num(lim.mfloor_start ?? 7000, 0)}`),
    kpi("Last check", day?.at ?? "–"),
    kpi("Lock", g.lock ? `since ${fmtTime(g.lock.locked_at)} · unlocks next trading morning` : "none"),
  ].join("");
  if (st.protect) renderProtect(st);
}

// Real-account rules (server sends the live values; these are only fallbacks for display)
const GUARD_DEFAULTS = { loss_limit: 2000, target: 1500, floor_pct: 0.7, trade_stop: 1000, max_trades: 3, month_target: 15000 };

// ---------- Level 2 auto-protect (Oracle executor pairing; Upstox only)
function renderProtect(st) {
  const kpi = (l, v, c = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b></div>`;
  const pr = st.protect ?? {}, ex = pr.executors ?? [];
  const ago = (t) => { if (!t) return "never"; const s = Math.round((Date.now() - Date.parse(t)) / 1000); return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : fmtTime(t); };
  $("x-exec").innerHTML = ex.length ? `<div class="table-wrap"><table class="signals"><tr><th>Code</th><th>IP</th><th>Status</th><th>Last check-in</th><th></th></tr>
    ${ex.map((e) => `<tr><td><b>${esc(e.code)}</b></td><td>${esc(e.ip ?? "")}<br><span class="hint">v${esc(e.version ?? "")}</span></td>
      <td><span class="pill ${e.paired ? "ok" : "warn"}">${e.paired ? "paired" : "waiting for you"}</span></td><td>${esc(ago(e.last_seen))}</td>
      <td>${e.paired ? "" : `<button class="x-approve" data-id="${esc(e.id)}" data-code="${esc(e.code)}">Approve</button> `}<button class="x-revoke" data-id="${esc(e.id)}">Remove</button></td></tr>`).join("")}
    </table></div>` : `<p class="hint">No server has asked to pair yet. Once it is installed it shows a 6-character code here.</p>`;
  document.querySelectorAll(".x-approve").forEach((b) => (b.onclick = async () => {
    if (!confirm(`Approve server with code ${b.dataset.code}? Only approve if this is the code your server printed.`)) return;
    try { renderProtect(await trader("exec_approve", { id: b.dataset.id })); $("s-exec-msg").textContent = "✅ Server paired."; } catch (e) { $("s-exec-msg").textContent = e.message; }
  }));
  document.querySelectorAll(".x-revoke").forEach((b) => (b.onclick = async () => {
    if (!confirm("Remove this server? It will stop protecting your accounts until paired again.")) return;
    try { renderProtect(await trader("exec_revoke", { id: b.dataset.id })); } catch (e) { $("s-exec-msg").textContent = e.message; }
  }));
  const today = st.date;
  const u = pr.up && pr.up.date === today ? pr.up : null;
  const modeTxt = { NORMAL: "🟢 normal", TARGET_PROTECT: `🎯 protecting ${Math.round((st.guard?.limits?.floor_pct ?? 0.7) * 100)}% of today's best`, LOSS_EXIT: "🛑 loss cap · exiting", FLOOR_EXIT: "🔐 floor · exiting", LOCKED: "🔒 locked" };
  $("x-up").innerHTML = [
    kpi("Mode", u ? modeTxt[u.mode] ?? esc(u.mode) : "–"), kpi("Upstox P&L", u ? rs(u.pnl ?? 0) : "–", (u?.pnl ?? 0) >= 0 ? "up" : "down"),
    kpi("Last check", u?.at ?? "–"),
  ].join("");
}
async function protectRefresh() { try { renderProtect(await trader("state")); } catch (e) { $("x-msg").textContent = e.message; } }
$("x-refresh").onclick = protectRefresh;

// ---------- Overview: summary tiles, guard summary, today's setups (display only)
async function guardOpen() {
  try { renderPracticeState(await trader("state")); } catch (e) { $("x-msg").textContent = e.message; }
}
async function loadOverview() {
  const tile = (label, value, sub, cls = "", go = "") => `<div class="tile"${go ? ` data-go="${go}" role="button" tabindex="0"` : ""}><span>${label}</span><b class="${cls}">${value}</b><small>${sub}</small></div>`;
  const LABELS = ["Real account · today", "Practice Desk · today", "Paper · Trend Rider · month", "Signals · today"];
  const now = new Date(), wk = now.toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" });
  $("ov-sub").textContent = `${now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" })} · ${
    !["Sat", "Sun"].includes(wk) && istHm() >= "09:15" && istHm() <= "15:30" ? "Market open" : "Market closed"} · updated ${istHm()}`;
  const tiles = ["–", "–", "–", "–"].map(() => null);
  const today = istToday(), m0 = today.slice(0, 8) + "01";
  try { // 3. paper: Trend Rider this month
    const st = (await config("settings")) ?? {}, from = [m0, String(st.paper_start ?? m0)].sort().pop();
    const [trades, todays] = await Promise.all([rows(sb.from("signals").select("pnl_rs").in("status", CLOSED).gte("date", from)),
      rows(sb.from("signals").select("status").eq("date", today))]);
    const tot = trades.reduce((a, t) => a + (t.pnl_rs ?? 0), 0), wins = trades.filter((t) => (t.pnl_rs ?? 0) > 0).length;
    tiles[2] = tile(LABELS[2], rupee(tot), `${trades.length} trade${trades.length === 1 ? "" : "s"}${trades.length ? ` · ${Math.round((wins / trades.length) * 100)}% won` : ""} · today ${todays.length ? `${todays.length} setup${todays.length === 1 ? "" : "s"}` : "no setup"}`,
      tot >= 0 ? "up" : "down", "results");
  } catch (e) { console.error(e); }
  try { // 4. Signal Desk
    const all = await rows(sb.from("signal_alerts").select("*").gte("date", m0).order("date").order("time"));
    const td = all.filter((a) => a.date === today), done = all.filter((a) => SD_DONE.includes(a.status)), hit = done.filter((a) => a.status === "HIT").length;
    const last = td[td.length - 1], lr = last ? sdTrack(last) : null;
    tiles[3] = tile(LABELS[3], `${td.length} alert${td.length === 1 ? "" : "s"}`,
      `${last ? `${esc(sdLabel(last))} ${last.time} · ${lr.pts == null ? lr.status.toLowerCase() : lr.status === "RUNNING" ? `running ${sdPts(lr.pts)}` : `${lr.status} ${sdPts(lr.pts)}`} · ` : ""}month ${done.length ? `${Math.round((hit / done.length) * 100)}% hit of ${done.length}` : "no results yet"}`,
      "", "signals");
  } catch (e) { console.error(e); }
  let gs = null;
  try { gs = await trader("state"); } catch (e) { console.error(e); }
  if (gs) {
    const g = gs.guard ?? {}, lim = { ...GUARD_DEFAULTS, ...(g.limits ?? {}) };
    const day = g.day && g.day.date === gs.date ? g.day : null, pnl = day?.pnl ?? 0;
    const lockedNow = Boolean(g.lock) || day?.locked_by_app;
    tiles[0] = tile(LABELS[0], day ? rupee(pnl) : "₹0",
      `${lockedNow ? "🔒 " : ""}${day?.trades ?? 0}/${lim.max_trades} trades · cap −₹${num(day?.cap ?? lim.loss_limit, 0)}${day?.mtd != null ? ` · month ${rs(Math.round(day.mtd + pnl))}` : ""}`, pnl >= 0 ? "up" : "down", "guard");
    tiles[1] = tile(LABELS[1], rupee(gs.realised ?? 0), `${gs.trades.length} trade${gs.trades.length === 1 ? "" : "s"} · balance ₹${num(gs.account?.balance ?? 0, 0)}`, (gs.realised ?? 0) >= 0 ? "up" : "down", "practice");
    const pr = gs.protect ?? {}, up = pr.up && pr.up.date === gs.date ? pr.up : null;
    const ex = (pr.executors ?? []).find((e) => e.paired);
    const locked = Boolean(g.lock) || up?.mode === "LOCKED";
    const mode = locked ? `<span class="down">● Locked</span>` : { TARGET_PROTECT: `<span class="up">● Target hit · protecting</span>`,
      LOSS_EXIT: `<span class="down">● Loss limit · exiting</span>`, FLOOR_EXIT: `<span class="warn">● Floor · exiting</span>` }[up?.mode] ?? `<span class="up">● Normal</span>`;
    const ago = ex?.last_seen ? Math.round((Date.now() - Date.parse(ex.last_seen)) / 1000) : null;
    $("ov-conn-ex").className = `dot ${!ex ? "err" : ago != null && ago < 120 ? "ok" : ""}`;
    $("ov-conn-ex").textContent = !ex ? "Guard server not paired" : ago != null && ago < 120 ? "Guard server online" : marketOpen() ? "Guard server offline" : "Guard server idle (market closed)";
    $("ov-guard").innerHTML = [
      ["Upstox", mode],
      ["Today's rules", `cap −₹${num(day?.cap ?? lim.loss_limit, 0)} · −₹${num(lim.trade_stop, 0)}/trade · max ${lim.max_trades} trades`],
      ["Month so far", day?.month_lock ? `<span class="down">🔒 locked for the month</span>` : day?.mtd != null ? `${rs(Math.round(day.mtd + (day.pnl ?? 0)))} of +₹${num(lim.month_target ?? 15000, 0)}${day.mfloor != null ? ` · floor +₹${num(day.mfloor, 0)}` : ""}` : "–"],
      ["Profit floor", day?.floor != null ? `<span class="up">+₹${num(day.floor, 0)}</span> (best +₹${num(day.peak ?? 0, 0)})` : `starts at +₹${num(lim.target, 0)}`],
      ["Guard server", !ex ? `<span class="warn">not paired</span>` : ago == null ? "paired" : ago < 120 ? `checked ${ago}s ago` : ago < 5400 ? `checked ${Math.round(ago / 60)} min ago` : `last seen ${esc(fmtTime(ex.last_seen))}`],
    ].map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
  } else $("ov-guard").innerHTML = `<tr><td class="hint">Guard status unavailable right now.</td></tr>`;
  $("ov-tiles").innerHTML = tiles.map((t, i) => t ?? tile(LABELS[i], "–", "&nbsp;")).join("");
  document.querySelectorAll("#ov-tiles .tile[data-go]").forEach((el) => {
    el.onclick = () => showTab(el.dataset.go);
    el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showTab(el.dataset.go); } };
  });
  try {
    const list = await rows(sb.from("signals").select("*").eq("date", istToday()).order("id", { ascending: false }).limit(8));
    const tone = { PENDING: "warn", TRIGGERED: "ok", TARGET: "ok", SL: "err", SKIPPED: "", CANCELLED: "", TIME_EXIT: "" };
    $("ov-setups").innerHTML = list.length ? list.map((x) => {
      const name = x.strike ? `NIFTY ${num(x.strike, 0)} ${esc(x.side)}` : `NIFTY ${esc(x.side ?? "")}`;
      const detail = x.pnl_rs != null ? `Premium ₹${num(x.entry_premium)} → ₹${num(x.exit_premium)} · ${esc(x.exit_reason ?? "")}`
        : x.status === "SKIPPED" || x.status === "CANCELLED" ? esc(x.reason ?? "")
        : `Trigger ${num(x.trigger)} · SL ${num(x.sl)} · Target ${num(x.target)} · ${esc(x.b_time)} candle`;
      const val = x.pnl_rs != null ? `<span class="${x.pnl_rs >= 0 ? "up" : "down"}">${rupee(x.pnl_rs)}</span>` : x.r != null && x.status !== "SKIPPED" ? `${num(x.r)}R` : "—";
      return `<div class="setup"><span><span class="pill ${tone[x.status] ?? ""}">${esc(x.status)}</span></span><div><div class="k">${name}</div><div class="d">${detail}</div></div><div class="v">${val}</div></div>`;
    }).join("") : `<p class="hint">No setups yet today. The scanner checks after every 15-min candle (09:31–15:16); all past setups are on the Setups page.</p>`;
  } catch (e) { $("ov-setups").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}

if (new URLSearchParams(location.search).get("upstox") === "ok") {
  history.replaceState(null, "", location.pathname);
}

// =====================================================================
// SETTINGS (owner, 2 Dec 2026): broker connection, profile, my rules (tighten now / loosen next month), Telegram, theme
// =====================================================================
$("btn-settings").onclick = () => showTab("settings");
$("ov-conn").onclick = () => showTab("settings");
document.querySelectorAll(".go-settings").forEach((a) => (a.onclick = (e) => { e.preventDefault(); showTab("settings"); }));
const ST = { rules: null, edits: {} };
async function settingsOpen() {
  loadUpstoxStatus().catch(console.warn);
  protectRefresh();
  $("app-ver").textContent = (new URL(import.meta.url).searchParams.get("v") ?? "dev");
  themeMark();
  try { ST.rules = await trader("rules"); ST.edits = {}; renderRules(); } catch (e) { $("rules-box").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
const ruleFmt = (spec, v) => spec.unit === "pct" ? `${Math.round(v * 100)}%` : spec.unit === "n" ? String(v) : `₹${num(v, 0)}`;
function ruleEffect(spec, cur, v) {
  if (v === cur) return "";
  const tighter = spec.tighter === "lower" ? v < cur : spec.tighter === "higher" ? v > cur : false;
  return tighter ? `<span class="up eff">tighter · applies now</span>` : `<span class="warn eff">${spec.tighter === "month" ? "capital" : "looser"} · from the 1st of next month</span>`;
}
function renderRules() {
  const r = ST.rules, cur = r.current;
  $("rules-box").innerHTML = `<div class="table-wrap"><table class="signals rules-tbl"><tr><th>Rule</th><th>Now</th><th>Change to</th></tr>
    ${r.spec.map((sp) => {
      const v = ST.edits[sp.key] ?? cur[sp.key], shown = sp.unit === "pct" ? Math.round(v * 100) : v;
      return `<tr class="${ST.edits[sp.key] != null && ST.edits[sp.key] !== cur[sp.key] ? "changed" : ""}"><td>${esc(sp.label)}</td><td class="now"><b>${ruleFmt(sp, cur[sp.key])}</b></td>
        <td><input type="number" inputmode="decimal" data-key="${sp.key}" value="${shown}" min="${sp.unit === "pct" ? sp.min * 100 : sp.min}" max="${sp.unit === "pct" ? sp.max * 100 : sp.max}"
          step="${sp.unit === "pct" ? sp.step * 100 : sp.step}" aria-label="${esc(sp.label)}${sp.unit === "pct" ? " (%)" : ""}" />${sp.unit === "pct" ? " %" : ""}
          <div>${ST.edits[sp.key] != null ? ruleEffect(sp, cur[sp.key], ST.edits[sp.key]) : ""}</div></td></tr>`;
    }).join("")}</table></div>`;
  document.querySelectorAll("#rules-box input").forEach((inp) => (inp.onchange = () => {
    const sp = r.spec.find((x) => x.key === inp.dataset.key), raw = Number(inp.value);
    if (!Number.isFinite(raw)) return;
    const v = sp.unit === "pct" ? Math.round(raw) / 100 : raw;
    if (v === cur[sp.key]) delete ST.edits[sp.key]; else ST.edits[sp.key] = v;
    // update only this row (re-rendering the table while the field is losing focus breaks Safari/Chrome)
    const tr = inp.closest("tr"), changed = ST.edits[sp.key] != null;
    tr.classList.toggle("changed", changed);
    tr.querySelector("td:last-child div").innerHTML = changed ? ruleEffect(sp, cur[sp.key], v) : "";
    $("btn-rules-save").disabled = !Object.keys(ST.edits).length;
  }));
  const p = r.pending;
  $("rules-pending").innerHTML = p && Object.keys(p.changes ?? {}).length ? `<div class="pending-box">⏳ Waiting to apply on <b>${esc(fmtDay(p.from))}</b>:
    ${Object.entries(p.changes).map(([k, v]) => { const sp = r.spec.find((x) => x.key === k); return sp ? `${esc(sp.label)} ${ruleFmt(sp, cur[k])} → <b>${ruleFmt(sp, v)}</b>` : esc(k); }).join(" · ")}
    <button id="btn-rules-cancel">Cancel waiting changes</button></div>` : "";
  if ($("btn-rules-cancel")) $("btn-rules-cancel").onclick = async () => {
    if (!confirm("Cancel the waiting rule changes? Your current rules stay.")) return;
    try { ST.rules = await trader("rules_cancel"); renderRules(); $("rules-msg").textContent = "Waiting changes cancelled."; } catch (e) { $("rules-msg").textContent = e.message; }
  };
  $("btn-rules-save").disabled = !Object.keys(ST.edits).length;
  const f = r.fixed;
  $("rules-fixed").innerHTML = `Profit floor never below +₹${num(f.floor, 0)} · good-day rule: after a day of +₹${num(f.good_day, 0)} or more, the cap is ${Math.round(f.good_pct * 100)}% of that profit (never below ₹${num(f.cap_min, 0)}) ·
    month floor: once a day closes the month at +₹${num(f.mfloor_start, 0)}, the month keeps at least ₹${num(f.mfloor_min, 0)} or ${Math.round(f.mfloor_pct * 100)}% of its best close.
    These change at the monthly review.`;
}
$("btn-rules-reset").onclick = () => { ST.edits = {}; if (ST.rules) renderRules(); $("rules-msg").textContent = ""; };
$("btn-rules-save").onclick = async () => {
  const r = ST.rules, lines = Object.entries(ST.edits).map(([k, v]) => { const sp = r.spec.find((x) => x.key === k); const t = sp.tighter === "lower" ? v < r.current[k] : sp.tighter === "higher" ? v > r.current[k] : false;
    return `• ${sp.label}: ${ruleFmt(sp, r.current[k])} → ${ruleFmt(sp, v)} (${t ? "now" : "from the 1st of next month"})`; });
  if (!confirm(`Save these rule changes?\n\n${lines.join("\n")}`)) return;
  $("btn-rules-save").disabled = true;
  try { ST.rules = await trader("rules_set", { changes: ST.edits }); ST.edits = {}; renderRules(); $("rules-msg").textContent = "✅ Saved — details sent to your Telegram."; }
  catch (e) { $("rules-msg").textContent = `⛔ ${e.message}`; $("btn-rules-save").disabled = false; }
};
$("btn-tg-test").onclick = async () => {
  $("tg-msg").textContent = "Sending…";
  try { const r = await trader("telegram_test"); $("tg-msg").textContent = r.ok ? "✅ Sent — check Telegram." : "⛔ Telegram didn't accept it (bot token / chat id)."; } catch (e) { $("tg-msg").textContent = e.message; }
};
$("pw-form").onsubmit = async (e) => {
  e.preventDefault();
  const a = $("pw-new").value, b = $("pw-new2").value;
  if (a.length < 10) return ($("pw-msg").textContent = "At least 10 characters.");
  if (a !== b) return ($("pw-msg").textContent = "The two passwords don't match.");
  $("btn-pw").disabled = true;
  const { error } = await sb.auth.updateUser({ password: a });
  $("btn-pw").disabled = false;
  if (error) { $("pw-msg").textContent = `⛔ ${error.message}`; return; }
  $("pw-new").value = $("pw-new2").value = "";
  $("pw-msg").textContent = "✅ Password changed. Use it next time you sign in.";
};
$("btn-signout").onclick = () => sb.auth.signOut();
$("btn-signout-others").onclick = async () => {
  if (!confirm("Sign out every other device (other browsers, phone, old iPad sessions)? This device stays signed in.")) return;
  const { error } = await sb.auth.signOut({ scope: "others" });
  $("sess-msg").textContent = error ? `⛔ ${error.message}` : "✅ Other devices are signed out.";
};
// theme: Auto (device) / Light / Dark — remembered on this device
function themeMark() {
  let t = "auto"; try { t = localStorage.getItem("nd-theme") || "auto"; } catch { /* private mode */ }
  document.querySelectorAll("#theme-seg button").forEach((b) => b.classList.toggle("on", b.dataset.theme === t));
}
document.querySelectorAll("#theme-seg button").forEach((b) => (b.onclick = () => {
  const t = b.dataset.theme;
  try { if (t === "auto") localStorage.removeItem("nd-theme"); else localStorage.setItem("nd-theme", t); } catch { /* private mode */ }
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  themeMark();
  window.dispatchEvent(new Event("nd-theme"));
}));

// Reload button (sidebar): fetch the newest app files and restart — the home-screen app has no browser reload.
$("btn-reload").onclick = async () => {
  $("btn-reload").classList.add("spin"); $("btn-reload").disabled = true;
  try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch { /* reload anyway */ }
  location.reload();
};

// Home-screen web app: cache the app's own files for a fast start (live data is never cached — see sw.js).
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("service worker not registered:", e.message));
}
