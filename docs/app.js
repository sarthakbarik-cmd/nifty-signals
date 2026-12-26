// Dashboard: Today (levels, Phase 2) and Data (candles, Phase 1) — Supabase edition.
// Reads tables through owner-only RLS and calls the `api` Edge Function. No order actions anywhere.
import { LiveChart, LiveFeed } from "./live.js?v=20261207a"; // ?v= : bump with index.html so files always match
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

// ---------- tabs (owner, 6 Dec 2026): Overview · Practice · Account (Today · Journal · Reports · ⚙ Settings). Layout only.
// Old page names still work: guard → Account Today, signals / results → Account Reports, settings / data → Account Settings.
document.querySelectorAll("#nav button[data-tab]").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
const OLD_TABS = { guard: ["account", "today"], signals: ["account", "reports", "sd"], results: ["account", "reports", "tr"], settings: ["account", "settings"], data: ["account", "settings"] };
let curTab = "today", acCur = "today";
function showTab(name, sub = null, part = null) {
  if (OLD_TABS[name]) [name, sub, part] = OLD_TABS[name];
  curTab = name;
  document.querySelectorAll("#nav button[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  for (const t of ["today", "practice", "account"]) $(`tab-${t}`).classList.toggle("hidden", t !== name);
  window.scrollTo({ top: 0 });
  if (name === "practice") practiceOpen(); else practiceStop();
  if (name === "today") loadOverview();
  if (name === "account") acTab(sub ?? acCur, part);
  const sdOn = name === "today" || (name === "account" && acCur === "reports");
  if (sdOn) sdOpen(); else sdStop();
}
function acTab(name, part = null) {
  acCur = name;
  document.querySelectorAll("#ac-tabs button").forEach((b) => { b.classList.toggle("on", b.dataset.at === name); b.setAttribute("aria-selected", String(b.dataset.at === name)); });
  for (const t of ["today", "journal", "reports", "settings"]) $(`at-${t}`).classList.toggle("hidden", t !== name);
  $("btn-settings").setAttribute("aria-pressed", String(name === "settings"));
  $("btn-settings").classList.toggle("on", name === "settings");
  if (name === "today") guardOpen();
  if (name === "journal") loadJournal();
  if (name === "reports") { rpTab(part ?? RP.cur); if (curTab === "account") sdOpen(); }
  else if (curTab === "account") sdStop();
  if (name === "settings") settingsOpen();
}
document.querySelectorAll("#ac-tabs button").forEach((b) => (b.onclick = () => acTab(b.dataset.at)));
const RP = { cur: "sd" };
function rpTab(name) {
  RP.cur = name;
  document.querySelectorAll("#rp-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.rp === name));
  $("rp-sd").classList.toggle("hidden", name !== "sd"); $("rp-tr").classList.toggle("hidden", name !== "tr"); $("rp-rc").classList.toggle("hidden", name !== "rc"); $("rp-sh").classList.toggle("hidden", name !== "sh"); $("rp-co").classList.toggle("hidden", name !== "co");
  if (name === "co") loadCoach();
  if (name === "tr") { loadResults(); loadSignals(); loadSetups(); }
  if (name === "rc") loadResearch();
  if (name === "sh") loadShadow();
}
document.querySelectorAll("#rp-tabs button").forEach((b) => (b.onclick = () => rpTab(b.dataset.rp)));
/** Account → ⚙ Settings with one section opened (conn · rules · tg · profile · app · backup · adv). */
function openSettings(sec) {
  showTab("account", "settings");
  const d = sec && $(`set-${sec}`);
  if (d) { d.open = true; setTimeout(() => d.scrollIntoView({ behavior: "smooth", block: "start" }), 60); }
}
document.addEventListener("click", (e) => {
  const a = e.target.closest?.(".go-settings");
  if (a) { e.preventDefault(); openSettings(a.dataset.sec ?? "rules"); }
});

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
    if (curTab === "today") sdOpen();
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
  const wk = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" });
  OVA.up = !ok && !["Sat", "Sun"].includes(wk) && istHm() >= "08:30" && istHm() < "15:45" ? "Upstox login needed for today — tap Connect, then Approve on your phone." : null;
  ovAlert();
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
    $("levels").innerHTML = `<p class="hint">No levels stored for ${esc(date || "any day")} yet.</p>`;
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
    if (advOpen()) loadDay($("day").value);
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

// Settings → Advanced: the session check and log load when the section is opened
const advOpen = () => curTab === "account" && acCur === "settings" && $("set-adv").open;
$("set-adv").addEventListener("toggle", () => { if (advOpen()) { loadDay($("day").value); loadLogs(); } });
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
    if (!list.length) { box.innerHTML = `<p class="hint">No signals yet.</p>`; return; }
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
    : `<p class="hint">${marketOpen() ? "No alert yet today." : "No alert today."}</p>`;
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
    $("sd-kinds").textContent = by.size ? `By setup: ${[...by].map(([k, v]) => `${k} ${v.hit}/${v.n}`).join(" · ")}` : "";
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
  </table></div>` : `<p class="hint">No earlier alerts${f ? " for this setup" : ""}.</p>`;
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
  $("p-msg").textContent = `📡 ${a.kind} ${sdArrow(a.dir)} · ${a.time} candle — NIFTY ${num(a.strike, 0)} ${a.option_type} chosen (alert price ₹${num(a.option_ltp)}).`;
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
    </table></div>` : `<p class="hint">No closed paper trades yet.</p>`;

  } catch (e) {
    kp.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}
$("btn-res-refresh").onclick = () => { loadResults(); loadSetups(); };

/** Paper setups beside Trend Rider (rules: brklive.ts, ddlive.ts in supabase/functions/_shared), compared with it over the same days. */
const SETUPS = [{ id: "bk", table: "paper_breakout", name: "Range breakout", review: 20 }, { id: "dd", table: "paper_dd", name: "DD Nifty", review: 40 }];
const BK_TXT = { TARGET: "target", SL: "SL", TRAIL: "trailing SL", CAP: "₹2,000 stop", EMERGENCY: "₹3,000 stop", TIME: "15:15 exit", FLIP: "Supertrend exit" };
const loadSetups = () => SETUPS.forEach(loadSetup);
async function loadSetup({ id, table, name, review }) {
  try {
    const days = await rows(sb.from(table).select("*").order("date", { ascending: true }));
    const kpi = (label, value, cls = "") => `<div class="kpi"><span>${label}</span><b class="${cls}">${value}</b></div>`;
    if (!days.length) {
      $(`${id}-kpis`).innerHTML = kpi("Trades", `0 of ${review}`); $(`${id}-vs`).textContent = "";
      $(`${id}-trades`).innerHTML = `<p class="hint">Starts on the next trading day.</p>`; return;
    }
    const tr = days.filter((d) => d.pnl_rs != null), sum = (l) => l.reduce((a, t) => a + Number(t.pnl_rs), 0), won = (l) => l.filter((t) => Number(t.pnl_rs) > 0).length;
    const pc = (l) => (l.length ? `${Math.round((won(l) / l.length) * 100)}% won` : "no trades"), n = (l) => `${l.length} trade${l.length === 1 ? "" : "s"}`;
    $(`${id}-kpis`).innerHTML = [kpi("Paper since", esc(fmtDay(days[0].date))), kpi("Trades", `${tr.length} of ${review}`), kpi("Winners", tr.length ? `${won(tr)} (${Math.round((won(tr) / tr.length) * 100)}%)` : "–"),
      kpi("Total P&L", tr.length ? rupee(sum(tr)) : "–", sum(tr) >= 0 ? "up" : "down"), kpi("Worst trade", tr.length ? rupee(Math.min(...tr.map((t) => Number(t.pnl_rs)))) : "–")].join("");
    const rider = await rows(sb.from("signals").select("date,pnl_rs").in("status", CLOSED).gte("date", days[0].date).lte("date", days[days.length - 1].date));
    $(`${id}-vs`).innerHTML = `<b>Same ${days.length} day${days.length === 1 ? "" : "s"}:</b> ${name} ${rupee(sum(tr))} (${n(tr)}, ${pc(tr)}) · Trend Rider ${rupee(sum(rider))} (${n(rider)}, ${pc(rider)})`;
    let run = 0; for (const t of tr) t._run = run += Number(t.pnl_rs);
    $(`${id}-trades`).innerHTML = tr.length ? `<div class="table-wrap"><table class="signals">
      <tr><th>Date · time</th><th>Trade</th><th>Result</th><th>Premium</th><th>P&L</th><th>Running</th></tr>
      ${tr.slice().reverse().map((t) => `<tr>
        <td>${esc(fmtDay(t.date))}<br><span class="hint">${esc(t.entry_time)} → ${esc(t.exit_time)}</span></td>
        <td>${num(t.strike, 0)} ${esc(t.side)}<br><span class="hint">1 lot · ${esc(t.expiry ?? "")}</span></td>
        <td><span class="pill ${t.status === "TARGET" ? "ok" : ["SL", "CAP", "EMERGENCY"].includes(t.status) ? "err" : ""}">${esc(BK_TXT[t.status] ?? t.status)}</span></td>
        <td>₹${num(t.entry_premium)} → ₹${num(t.exit_premium)}</td>
        <td class="${Number(t.pnl_rs) >= 0 ? "up" : "down"}"><b>${rupee(Number(t.pnl_rs))}</b></td>
        <td>${rupee(t._run)}</td></tr>`).join("")}
    </table></div>` : `<p class="hint">No paper trades yet.</p>`;
  } catch (e) { $(`${id}-kpis`).innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}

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
/** Overview's key levels on the Practice Desk chart too (owner, 2 Dec 2026), with short labels — Nifty index chart only. */
const LV_CACHE = new Map();
async function pcLevels(day) {
  if (!PC.chart) return;
  if (PC.key !== NIFTY_KEY || !day) { PC.chart.setLevels([], null); return; }
  try {
    if (!LV_CACHE.has(day)) LV_CACHE.set(day, lvFromRow(await one(sb.from("levels").select("*").eq("date", day))));
    const lv = LV_CACHE.get(day);
    if (!lv) { PC.chart.setLevels([], null); return; }
    PC.chart.setLevels(levelRows(lv).map(([k, v, kind]) => ({ price: v, title: k === "Call OI" ? "C-OI" : k === "Put OI" ? "P-OI" : k, kind })),
      { lo: Math.min(lv.BC, lv.TC), hi: Math.max(lv.BC, lv.TC) });
  } catch (e) { console.warn("levels", e); }
}
async function pcLoad(force = false) {
  if (P.replayOn) { P.replayOn = false; PC.key = null; }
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
    pcLevels(istToday());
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
  if (P.replayOn) return;
  PC.chart.drawTrade(open ? { entry: open.entry_price, sl: open.sl_pts > 0 ? open.sl_price : null, target: open.tgt_pts > 0 ? open.target_price : null, trailing: open.trail && open.sl_price !== open.entry_price - open.sl_pts } : null);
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
  if (btns) for (const b of btns) { const v = b.querySelector(".v"); if (v) v.textContent = num(t.ltp); b.dataset.l = t.ltp; const c = b.querySelector(".c"); if (c && b.dataset.cp) chgInto(c, t.ltp, +b.dataset.cp); }
  if (P.sel && t.key === P.sel.key) P.sel.ltp = t.ltp;
  const open = P.trades.find((x) => x.status === "OPEN" && x.instrument_key === t.key);
  if (open) open.last_price = t.ltp;
  if ((P.sel && t.key === P.sel.key) || open) { if (!ladderPaint) { ladderPaint = true; requestAnimationFrame(() => { ladderPaint = false; renderTicket(); pdLive(); }); } }
  if (P.unders && t.key === P.unders[P.u]?.key) { $("p-spot").textContent = `Spot ${num(t.ltp)} · lot ${P.lot} · live`; $("pd-spot").textContent = num(t.ltp); P.spot = t.ltp; }
}
const chgInto = (el, ltp, cp) => { if (!(cp > 0) || ltp == null) { el.textContent = ""; return; } const p = ((ltp - cp) / cp) * 100; el.textContent = `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`; el.className = `c ${p >= 0 ? "up" : "down"}`; };
const istHm = () => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
/** F&O is open 09:15–15:45 from 7 Dec 2026 (shares and the index 09:15–15:30, then the closing auction). Used for the Overview label and alerts only. */
const foOpen = () => { const d = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }); const t = istHm(); return !["Sat", "Sun"].includes(d) && t >= "09:15" && t < "15:45"; };
const marketOpen = () => { const d = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }); const t = istHm(); return !["Sat", "Sun"].includes(d) && t >= "09:15" && t <= "15:30"; };
const rs = (x) => `${x < 0 ? "−" : x > 0 ? "+" : ""}₹${Math.round(Math.abs(x)).toLocaleString("en-IN")}`;

/** Market closed (before 09:15, after 15:30, weekends, NSE holidays): the desk shows the last session for review. */
async function practiceIsClosed() {
  if (!marketOpen()) return true;
  try { return ((await config("holidays"))?.dates ?? []).includes(istToday()); } catch { return false; }
}
async function practiceOpen() {
  protectRefresh();
  pdTab(PT.tab);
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
async function pcLoadClosed(replay = null) {
  if (!window.LightweightCharts) return;
  const today = replay ?? istToday(), wk = new Date().toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" });
  const want = P.unders?.[P.u]?.key ?? NIFTY_KEY;
  let key = want, day = null, candles = [], note = PC.src === "opt" ? "Option charts are live-only — showing the index. " : "";
  const fromUpstox = async (k) => {
    const r = await trader("chart", { key: k, days: 1 }), c = r.candles ?? [];
    const last = c.length ? c[c.length - 1].t.slice(0, 10) : null;
    return last ? { day: last, candles: c.filter((x) => x.t.slice(0, 10) === last) } : null;
  };
  try {
    if (want === NIFTY_KEY || replay) {
      const row = await one(sb.from("candles_1m").select("date,candles").lte("date", today).order("date", { ascending: false }).limit(1));
      if (row) { day = row.date; candles = row.candles; }
      // after today's close, before the evening save: today's candles from Upstox (only while logged in)
      if (!replay && day !== today && !["Sat", "Sun"].includes(wk) && istHm() >= "15:30") { try { const u = await fromUpstox(NIFTY_KEY); if (u && u.day > (day ?? "")) ({ day, candles } = u); } catch { /* not logged in */ } }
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
  pcLevels(day);
  const name = key === NIFTY_KEY ? "NIFTY" : P.u;
  $("pc-title").textContent = `${name} · ${replay ? "replay" : "last session"} · ${fmtDay(day)}`;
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
  $("pc-msg").textContent = replay ? `Replay of ${fmtDay(day)}${review.length ? "" : " (no practice trades or alerts that day)"}. ${P.closed ? "" : "Tap ↻ on the chain or switch Index/Option to go back to live."}`
    : `${note}Market closed — reviewing ${fmtDay(day)}${review.length ? "" : " (no practice trades or alerts that day)"}. Live chart returns at 09:15.`;
  if (replay) { PC.chart.drawTrade(null); PC.chart.drawGuide(null); PC.chart.setMarkers(review); P.replayOn = true; return; }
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
    $("p-spot").textContent = `Spot ${num(r.spot)} · lot ${P.lot} · updated ${istHm()}`;
    P.spot = r.spot; if (P.u === "NIFTY" || !$("pd-spot").dataset.idx) $("pd-spot").textContent = num(r.spot);
    const atm = r.rows.reduce((a, x) => (Math.abs(x.strike - r.spot) < Math.abs(a.strike - r.spot) ? x : a), r.rows[0] ?? { strike: 0 });
    const cell = (o, x, side) => { const itm = side === "CE" ? x.strike < r.spot : x.strike > r.spot;
      return `<button class="ltp${itm ? " itm" : ""}${P.sel?.key === o.key ? " sel" : ""}" data-k="${esc(o.key)}" data-s="${x.strike}" data-t="${side}" data-l="${o.ltp ?? ""}" data-cp="${o.cp ?? ""}">
        <b class="v">${num(o.ltp)}</b><small class="c"></small></button>`; };
    $("p-ladder").innerHTML = `<table class="chain"><tr><th>Call</th><th>Strike</th><th>Put</th></tr>
      ${r.rows.map((x) => `<tr class="${x.strike === atm.strike ? "atm" : ""}"><td>${cell(x.ce, x, "CE")}</td>
        <td class="s">${num(x.strike, 0)}${x.strike === atm.strike ? "<small>ATM</small>" : ""}</td><td>${cell(x.pe, x, "PE")}</td></tr>`).join("")}</table>`;
    document.querySelectorAll("#p-ladder button.ltp").forEach((b) => chgInto(b.querySelector(".c"), +b.dataset.l, +b.dataset.cp));
    // when the ladder scrolls in its own box (iPad / laptop layout), keep the at-the-money strike in view once per expiry
    const box = $("p-ladder"), atmRow = box.querySelector("tr.atm");
    if (atmRow && box.scrollHeight > box.clientHeight + 4 && P.centered !== `${P.u}@${P.expiry}`) {
      box.scrollTop = Math.max(0, atmRow.offsetTop - (box.clientHeight - atmRow.offsetHeight) / 2);
      P.centered = `${P.u}@${P.expiry}`;
    }
    const keys = new Map();
    document.querySelectorAll("#p-ladder .ltp").forEach((b) => {
      if (b.dataset.k) keys.set(b.dataset.k, [...(keys.get(b.dataset.k) ?? []), b]);
      b.onclick = () => { P.sel = { key: b.dataset.k, strike: +b.dataset.s, side: b.dataset.t, ltp: +b.dataset.l, cp: +b.dataset.cp || null };
        document.querySelectorAll("#p-ladder button.ltp.sel").forEach((x) => x.classList.remove("sel")); b.classList.add("sel");
        renderTicket(); sheet(true); if (PC.src === "opt") pcLoad(); };
    });
    const gone = [...P.ladder.keys()].filter((k) => !keys.has(k) && k !== PC.key && k !== P.sel?.key && !P.trades.some((t) => t.status === "OPEN" && t.instrument_key === k));
    if (gone.length) feed.unsubscribe(gone);
    P.ladder = keys;
    feed.subscribe([...keys.keys(), P.unders[P.u].key, ...(P.sel ? [P.sel.key] : []), ...P.trades.filter((t) => t.status === "OPEN").map((t) => t.instrument_key)], "ltpc");
    if (P.sel) { const row = r.rows.find((x) => x.ce.key === P.sel.key || x.pe.key === P.sel.key); if (row) P.sel.ltp = (P.sel.side === "CE" ? row.ce : row.pe).ltp; renderTicket(); }
    renderPracticeState(r.state);
  } catch (e) { $("p-msg").textContent = e.message; }
  finally { P.busy = false; }
}
// ---------- charges (same formula as supabase/functions/_shared/practice.ts — Upstox index options, rates from Mar/Apr 2026)
const CHG = { brokerage: 20, stt_sell: 0.0015, exch: 0.0003553, sebi: 10 / 1e7, stamp_buy: 0.00003, gst: 0.18 };
const r2 = (x) => Math.round(x * 100) / 100;
function legCharges(premium, side) {
  const brokerage = premium > 0 ? CHG.brokerage : 0, exch = premium * CHG.exch, sebi = premium * CHG.sebi;
  const stt = side === "SELL" ? premium * CHG.stt_sell : 0, stamp = side === "BUY" ? premium * CHG.stamp_buy : 0, gst = CHG.gst * (brokerage + exch + sebi);
  return { brokerage, stt, exch, sebi, stamp, gst, total: r2(brokerage + exch + sebi + stt + stamp + gst) };
}
const tradeCharges = (t, exit) => t.buy_charges == null ? 60 : r2(t.buy_charges + legCharges(exit * t.qty, "SELL").total);
const openPnl = (t) => Math.round(((t.last_price ?? t.entry_price) - t.entry_price) * t.qty - tradeCharges(t, t.last_price ?? t.entry_price));
const SLIP = 0.5; // paper fills: entry at LTP + 0.5, exit at LTP − 0.5
function renderTicket() {
  const lots = Math.max(1, Math.min(100, Math.floor(+$("p-lots").value || 1))), sl = +$("p-sl").value, tgt = +$("p-tgt").value, qty = lots * (P.lot || 0);
  const can = Boolean(P.sel) && !P.closed;
  $("p-buy").disabled = !can;
  $("p-qty").textContent = P.lot ? `= ${qty} qty` : "";
  if (!P.sel) {
    $("p-sel").textContent = P.closed ? "Paper trades open at 09:15." : "Tap a CE or PE price to choose a contract";
    $("p-sel-sub").textContent = ""; $("p-sel-ltp").textContent = ""; $("p-sel-chg").textContent = "";
    $("p-preview").innerHTML = ""; $("p-breakdown").classList.add("hidden"); $("p-buy").textContent = "Paper Buy"; $("p-sl-px").textContent = $("p-tgt-px").textContent = "";
    return;
  }
  const entry = r2(P.sel.ltp + SLIP), prem = entry * qty, buy = legCharges(prem, "BUY"), need = prem + buy.total;
  const avail = P.account?.available ?? null, rt = (x) => r2(buy.total + legCharges(x * qty, "SELL").total);
  const be = r2(entry + rt(entry) / Math.max(1, qty)), atSl = sl > 0 ? Math.round(-sl * qty - rt(entry - sl)) : null, atTg = tgt > 0 ? Math.round(tgt * qty - rt(entry + tgt)) : null;
  $("p-sel").textContent = `${P.u} ${num(P.sel.strike, 0)} ${P.sel.side}`;
  $("p-sel-sub").textContent = `${fmtDay(P.expiry)} · lot ${P.lot} · paper`;
  $("p-sel-ltp").textContent = `₹${num(P.sel.ltp)}`;
  chgInto($("p-sel-chg"), P.sel.ltp, P.sel.cp ?? 0);
  $("p-sl-px").textContent = sl > 0 ? `→ ₹${num(entry - sl)}` : "no SL"; $("p-tgt-px").textContent = tgt > 0 ? `→ ₹${num(entry + tgt)}` : "no target";
  const R = (x) => `₹${Math.round(x).toLocaleString("en-IN")}`;
  $("p-preview").innerHTML = `
    <div class="row-sb"><span>Premium (${qty} × ₹${num(entry)})</span><b>${R(prem)}</b></div>
    <div class="row-sb"><span>Buy charges</span><span>${R(buy.total)}</span></div>
    <div class="row-sb tot"><span>Capital required</span><span>${R(need)}</span></div>
    ${avail != null ? `<div class="row-sb hint"><span>Available after</span><span class="${avail - need < 0 ? "down" : ""}">${avail - need < 0 ? "not enough — " : ""}${R(avail - need)}</span></div>` : ""}
    <div class="row-sb sep"><span>Round-trip charges (est.)</span><b>${R(rt(entry))}</b></div>
    <div class="row-sb hint"><span>Break-even</span><span>₹${num(be)} · +${num(be - entry)} pt</span></div>
    ${atSl != null || atTg != null ? `<div class="row-sb"><span>At SL / at target</span><span>${atSl != null ? `<b class="down">${rs(atSl)}</b>` : "–"} · ${atTg != null ? `<b class="up">${rs(atTg)}</b>` : "–"}</span></div>` : ""}`;
  const sell = legCharges(prem, "SELL");
  $("p-breakdown").classList.remove("hidden");
  $("p-breakdown-body").innerHTML = `<table><tr><td></td><td>Buy</td><td>Sell (at same price)</td></tr>
    ${[["Brokerage", "brokerage"], ["STT", "stt"], ["Exchange", "exch"], ["GST", "gst"], ["Stamp duty", "stamp"], ["SEBI", "sebi"]].map(([l, k]) => `<tr><td>${l}</td><td>₹${num(buy[k])}</td><td>₹${num(sell[k])}</td></tr>`).join("")}
    <tr><td><b>Total</b></td><td><b>₹${num(buy.total)}</b></td><td><b>₹${num(sell.total)}</b></td></tr></table>`;
  $("p-buy").textContent = `Paper Buy · ${R(need)}`;
  if (avail != null && avail - need < 0) $("p-buy").disabled = true;
}
["p-lots", "p-sl", "p-tgt", "p-trail"].forEach((id) => ($(id).oninput = renderTicket));
// coach tag (optional): tap to pick, tap again to clear; reset after each order
const TAG = { why: null, conf: null };
function tagChips(id, key) {
  const box = $(id);
  const paint = () => box.querySelectorAll("button").forEach((b) => { const on = b.dataset.v === TAG[key]; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
  box.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; TAG[key] = TAG[key] === b.dataset.v ? null : b.dataset.v; paint(); };
  return paint;
}
const paintWhy = tagChips("p-why", "why"), paintConf = tagChips("p-conf", "conf");
paintWhy(); paintConf();
$("p-lots-dn").onclick = () => { $("p-lots").value = Math.max(1, (+$("p-lots").value || 1) - 1); renderTicket(); };
$("p-lots-up").onclick = () => { $("p-lots").value = Math.min(100, (+$("p-lots").value || 1) + 1); renderTicket(); };
// phone: the order form is a bottom sheet
const isPhone = () => window.matchMedia("(max-width: 760px)").matches;
function sheet(open) {
  const on = open && isPhone() && Boolean(P.sel);
  $("p-ticket-card").classList.toggle("open", on); $("sheet-dim").classList.toggle("hidden", !on);
}
$("sheet-dim").onclick = () => sheet(false);
$("p-sheet-close").onclick = () => sheet(false);
let toastTimer;
function toast(msg, err = false) {
  const t = $("toast"); t.textContent = msg; t.className = `toast${err ? " err" : ""}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add("hidden"), err ? 6000 : 3500);
}
$("pc-fold").onclick = () => { const c = $("pc-fold").closest(".card"), f = !c.classList.contains("folded"); c.classList.toggle("folded", f); $("pc-fold").textContent = f ? "▸" : "▾"; $("pc-fold").setAttribute("aria-expanded", String(!f)); store.set("pc-fold", f ? "1" : "0"); };
if (store.get("pc-fold", "0") === "1") $("pc-fold").click();
$("p-u").onchange = async () => { P.u = $("p-u").value; P.sel = null; if (P.closed) return pcLoad(); await loadExpiries(); practiceRefresh(); pcLoad(); };
$("p-exp").onchange = () => { P.expiry = $("p-exp").value; P.sel = null; renderTicket(); practiceRefresh(); if (PC.src === "opt") pcLoad(); };
$("p-refresh").onclick = () => { practiceRefresh(); if (P.replayOn) pcLoad(true); };
$("p-buy").onclick = async () => {
  if (!P.sel) return;
  $("p-buy").disabled = true; $("p-msg").textContent = "";
  const lots = +$("p-lots").value, name = `${num(P.sel.strike, 0)} ${P.sel.side}`;
  try {
    const st = await trader("place", { u: P.u, key: P.sel.key, lots, tgt_pts: +$("p-tgt").value || 0, sl_pts: +$("p-sl").value || 0, trail: $("p-trail").checked,
      tag_reason: TAG.why, tag_conf: TAG.conf ? +TAG.conf : null });
    TAG.why = TAG.conf = null; paintWhy(); paintConf();
    renderPracticeState(st); sheet(false);
    const t = (st.trades ?? []).filter((x) => x.status === "OPEN").pop();
    toast(`✅ Bought ${lots} lot ${P.u} ${name}${t ? ` @ ₹${num(t.entry_price)}` : ""}`);
  } catch (e) { toast(`⛔ ${e.message}`, true); }
  finally { renderTicket(); }
};
// ---------- Practice Desk sub-tabs: Trade · Positions · Orders · History · Funds (owner, 2 Dec 2026)
// (6 Dec 2026) three sub-tabs: today's orders sit under Positions, funds under History
const PT_OLD = { orders: "pos", funds: "hist" };
const PT = { tab: PT_OLD[store.get("pd-tab", "trade")] ?? store.get("pd-tab", "trade"), ordF: "all", range: "month" };
function pdTab(name, load = true) {
  name = PT_OLD[name] ?? name;
  if (!["trade", "pos", "hist"].includes(name)) name = "trade";
  PT.tab = name; store.set("pd-tab", name);
  document.querySelectorAll("#pd-tabs button").forEach((b) => { b.classList.toggle("on", b.dataset.pt === name); b.setAttribute("aria-selected", String(b.dataset.pt === name)); });
  for (const t of ["trade", "pos", "hist"]) $(`pt-${t}`).classList.toggle("hidden", t !== name);
  if (name !== "trade") sheet(false);
  if (!load) return;
  if (name === "hist") { loadHistory(); loadFunds(); }
  if (name === "trade" && PC.chart) setTimeout(() => window.dispatchEvent(new Event("resize")), 0);
}
document.querySelectorAll("#pd-tabs button").forEach((b) => (b.onclick = () => pdTab(b.dataset.pt)));
document.querySelectorAll("#ord-filter button").forEach((b) => (b.onclick = () => { PT.ordF = b.dataset.f; document.querySelectorAll("#ord-filter button").forEach((x) => x.classList.toggle("on", x === b)); renderOrders(); }));
document.querySelectorAll("#hist-range button").forEach((b) => (b.onclick = () => { PT.range = b.dataset.r; document.querySelectorAll("#hist-range button").forEach((x) => x.classList.toggle("on", x === b)); loadHistory(); }));
const hmIst = (iso) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
const holdMin = (t) => t.exit_at ? Math.max(0, Math.round((Date.parse(t.exit_at) - Date.parse(t.entry_at)) / 60000)) : null;
const EXIT_TXT = { SL: "SL hit", TARGET: "target hit", TRAIL: "trailing SL", BREAKEVEN: "breakeven (trail)", MANUAL: "closed by you", TIME: "15:15 auto-exit", CAP: "cap" };
const contractName = (t) => `${t.underlying ?? ""} ${num(t.strike, 0)} ${t.side ?? ""}`.trim();
/** Header numbers + live P&L on open positions (called on every price tick, throttled). */
function pdLive() {
  const open = P.trades.filter((t) => t.status === "OPEN"), openP = open.reduce((a, t) => a + openPnl(t), 0);
  const today = (P.realised ?? 0) + openP;
  $("pd-today").textContent = rs(today); $("pd-today").className = today >= 0 ? "up" : "down";
  $("pd-avail").textContent = P.account ? `₹${num(P.account.available, 0)}` : "–";
  $("pd-npos").textContent = open.length; $("pd-npos").classList.toggle("hidden", !open.length);
  $("pos-open").textContent = open.length ? rs(openP) : "–"; $("pos-open").className = `big-num ${openP >= 0 ? "up" : "down"}`;
  $("pos-use").textContent = `${open.length} open${P.account ? ` · ₹${num(P.account.in_use, 0)} in use` : ""}`;
  $("pos-real").textContent = `Realised today ${rs(P.realised ?? 0)}`;
  for (const t of open) {
    const card = document.querySelector(`.pos-card[data-id="${t.id}"]`); if (!card) continue;
    const pl = openPnl(t); card.querySelector(".pl").textContent = rs(pl); card.querySelector(".pl").className = `pl ${pl >= 0 ? "up" : "down"}`;
    card.querySelector(".ltp").textContent = num(t.last_price);
    const m = card.querySelector(".pos-bar i"); if (m) m.style.left = `${barPos(t)}%`;
  }
  const strip = $("pd-strip");
  strip.innerHTML = open.length ? `<section class="card strip"><span class="hint">Open</span><span class="grow">${open.map((t) => `<b>${esc(contractName(t))}</b> · ${t.lots} lot · avg ${num(t.entry_price)} · <b class="${openPnl(t) >= 0 ? "up" : "down"}">${rs(openPnl(t))}</b>`).join("<br>")}</span>
    <button class="danger" data-act="exit-all">Exit${open.length > 1 ? " all" : ""}</button></section>` : "";
  strip.querySelector("[data-act=exit-all]")?.addEventListener("click", exitAll);
}
const barPos = (t) => { const lo = t.sl_pts > 0 ? t.sl_price : t.entry_price * 0.9, hi = t.tgt_pts > 0 ? t.target_price : t.entry_price * 1.1;
  return Math.max(0, Math.min(100, ((t.last_price - lo) / Math.max(0.01, hi - lo)) * 100)); };
function renderPositions() {
  const open = P.trades.filter((t) => t.status === "OPEN");
  $("p-exit-all").classList.toggle("hidden", open.length < 2);
  $("p-trades").innerHTML = open.length ? open.map((t) => {
    const be = r2(t.entry_price + tradeCharges(t, t.entry_price) / t.qty), lo = t.sl_pts > 0 ? t.sl_price : t.entry_price * 0.9, hi = t.tgt_pts > 0 ? t.target_price : t.entry_price * 1.1;
    const bePct = Math.max(0, Math.min(100, ((be - lo) / Math.max(0.01, hi - lo)) * 100));
    return `<section class="card pos-card" data-id="${t.id}">
      <div class="row-sb"><div><div class="t">${esc(contractName(t))}</div><div class="m">${esc(fmtDay(t.expiry))} · ${t.lots} lot · ${t.qty} qty · ${hmIst(t.entry_at)}</div></div><div class="pl">–</div></div>
      <div class="nums"><span><span class="hint">Avg</span> <b>${num(t.entry_price)}</b></span><span><span class="hint">LTP</span> <b class="ltp">${num(t.last_price)}</b></span><span><span class="hint">B/E</span> <b>${num(be)}</b></span></div>
      <div class="pos-bar" style="--be:${bePct}%"><i style="left:${barPos(t)}%"></i></div>
      <div class="row-sb hint"><span>${t.sl_pts > 0 ? `SL ${num(t.sl_price)}${t.trail ? " (trailing)" : ""}` : "no SL"}</span><span>${t.tgt_pts > 0 ? `Target ${num(t.target_price)}` : "no target"}</span></div>
      <form class="pos-edit hidden" data-id="${t.id}">
        <label>Stop-loss price<input type="number" step="0.05" min="0" name="sl" value="${t.sl_pts > 0 ? t.sl_price : ""}" placeholder="none" inputmode="decimal"></label>
        <label>Target price<input type="number" step="0.05" min="0" name="tg" value="${t.tgt_pts > 0 ? t.target_price : ""}" placeholder="none" inputmode="decimal"></label>
        <label class="p-check"><input type="checkbox" name="trail" ${t.trail ? "checked" : ""}> Trail SL</label>
        <button type="submit" class="primary">Save</button><button type="button" data-act="cancel">Cancel</button>
      </form>
      <div class="row-sb"><button data-act="edit">Edit SL / target</button><button class="danger" data-act="exit">Exit</button></div>
    </section>`; }).join("") : `<section class="card"><p class="hint">No open positions.</p></section>`;
  document.querySelectorAll(".pos-card").forEach((c) => {
    const id = +c.dataset.id, form = c.querySelector(".pos-edit");
    c.querySelector("[data-act=exit]").onclick = async (e) => {
      e.target.disabled = true;
      try { const st = await trader("close", { id }); const t = (st.trades ?? []).find((x) => x.id === id); renderPracticeState(st); toast(`Closed ${contractName(t ?? {})} · ${t ? rs(t.pnl_rs ?? 0) : ""}`); }
      catch (err) { toast(`⛔ ${err.message}`, true); e.target.disabled = false; }
    };
    c.querySelector("[data-act=edit]").onclick = () => form.classList.toggle("hidden");
    form.querySelector("[data-act=cancel]").onclick = () => form.classList.add("hidden");
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { renderPracticeState(await trader("modify", { id, sl_price: +form.sl.value || 0, target_price: +form.tg.value || 0, trail: form.trail.checked })); toast("✅ SL / target updated"); }
      catch (err) { toast(`⛔ ${err.message}`, true); }
    };
  });
  pdLive();
}
async function exitAll() {
  const n = P.trades.filter((t) => t.status === "OPEN").length;
  if (n > 1 && !confirm(`Exit all ${n} open practice positions at market?`)) return;
  try { const st = await trader("close_all"); renderPracticeState(st); toast(`Closed ${n} position${n === 1 ? "" : "s"}`); } catch (e) { toast(`⛔ ${e.message}`, true); }
}
$("p-exit-all").onclick = exitAll;
function renderOrders() {
  const ev = [];
  for (const t of P.trades) {
    ev.push({ at: t.entry_at, kind: "in", t });
    if (t.exit_at) ev.push({ at: t.exit_at, kind: "out", t });
  }
  const list = ev.filter((e) => PT.ordF === "all" || e.kind === PT.ordF).sort((a, b) => b.at.localeCompare(a.at));
  const tone = { SL: "err", TARGET: "ok", TRAIL: "ok", BREAKEVEN: "", MANUAL: "", TIME: "" };
  $("pd-orders").innerHTML = list.length ? list.map(({ at, kind, t }) => kind === "in"
    ? `<div class="ord"><span class="tm">${hmIst(at)}</span><div><div class="t">BUY ${esc(contractName(t))} · ${t.lots} lot</div>
        <div class="m">@ ${num(t.entry_price)}${t.buy_charges != null ? ` · charges ₹${num(t.buy_charges, 0)}` : ""}${t.sl_pts > 0 ? ` · SL ${num(t.sl_pts)} pt` : ""}${t.tgt_pts > 0 ? ` · target ${num(t.tgt_pts)} pt` : ""}${t.trail ? " · trail" : ""}</div></div>
        <div class="r"><span class="pill ${t.status === "OPEN" ? "warn" : ""}">${t.status === "OPEN" ? "OPEN" : "FILLED"}</span></div></div>`
    : `<div class="ord"><span class="tm">${hmIst(at)}</span><div><div class="t">SELL ${esc(contractName(t))} · ${t.lots} lot</div>
        <div class="m">@ ${num(t.exit_price)} · ${EXIT_TXT[t.status] ?? esc(t.status)} · held ${holdMin(t)} min</div></div>
        <div class="r"><span class="pill ${tone[t.status] ?? ""}">${esc(t.status === "BREAKEVEN" ? "B/E" : t.status)}</span><b class="${(t.pnl_rs ?? 0) >= 0 ? "up" : "down"}">${rs(t.pnl_rs ?? 0)}</b></div></div>`).join("")
    : `<p class="hint">No orders today.</p>`;
}
const PD_FROM = "2026-12-01"; // paper account start (practice_rules.capital_from)
async function pdAllTrades(from) {
  return rows(sb.from("practice_trades").select("id,date,underlying,strike,side,lots,qty,entry_at,exit_at,entry_price,exit_price,status,pnl_rs,buy_charges,charges")
    .gte("date", from).order("entry_at"));
}
async function loadHistory() {
  const today = istToday(), from = PT.range === "week" ? shiftDate(today, -6) : PT.range === "month" ? today.slice(0, 8) + "01" : PD_FROM;
  let all = [];
  try { all = (await pdAllTrades([from, PD_FROM].sort().pop())).filter((t) => t.status !== "OPEN"); } catch (e) { $("hist-days").innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  const days = new Map(); for (const t of all) days.set(t.date, [...(days.get(t.date) ?? []), t]);
  const sum = (l) => l.reduce((a, t) => a + (t.pnl_rs ?? 0), 0), wins = all.filter((t) => (t.pnl_rs ?? 0) > 0).length;
  const kpi = (l, v, c = "", sub = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  $("hist-kpis").innerHTML = kpi({ week: "Last 7 days", month: "This month", all: "Since start" }[PT.range], rs(sum(all)), sum(all) >= 0 ? "up" : "down") +
    kpi("Win rate", all.length ? `${Math.round((wins / all.length) * 100)}%` : "–", "", `${wins} of ${all.length} trades`);
  const maxAbs = Math.max(1, ...[...days.values()].map((l) => Math.abs(sum(l))));
  $("hist-days").innerHTML = days.size ? [...days.entries()].reverse().map(([d, l]) => { const p = sum(l), w = l.filter((t) => (t.pnl_rs ?? 0) > 0).length;
    const holds = l.map(holdMin).filter((x) => x != null), avg = holds.length ? Math.round(holds.reduce((a, b) => a + b, 0) / holds.length) : 0;
    return `<button class="day-row" data-d="${d}"><b>${esc(fmtDay(d))}</b><b class="${p >= 0 ? "up" : "down"}">${rs(p)}</b>
      <span class="hint">${l.length} trade${l.length === 1 ? "" : "s"} · ${w} won · avg hold ${avg} min</span><span class="hint">›</span>
      <span class="bar" style="width:${Math.round((Math.abs(p) / maxAbs) * 100)}%;background:color-mix(in srgb, var(${p >= 0 ? "--up" : "--down"}) 35%, transparent)"></span></button>
      <div class="day-detail hidden" id="dd-${d}">${l.map((t) => `<div class="ord"><span class="tm">${hmIst(t.entry_at)}</span><div><div class="t">${esc(contractName(t))} · ${t.lots} lot</div>
        <div class="m">${num(t.entry_price)} → ${num(t.exit_price)} · ${EXIT_TXT[t.status] ?? esc(t.status)} · ${holdMin(t)} min</div></div>
        <div class="r"><b class="${(t.pnl_rs ?? 0) >= 0 ? "up" : "down"}">${rs(t.pnl_rs ?? 0)}</b></div></div>`).join("")}
        <button data-replay="${d}">Show this day on the chart</button></div>`; }).join("") : `<p class="hint">No closed practice trades in this period.</p>`;
  document.querySelectorAll(".day-row").forEach((b) => (b.onclick = () => $(`dd-${b.dataset.d}`).classList.toggle("hidden")));
  document.querySelectorAll("[data-replay]").forEach((b) => (b.onclick = () => { pdTab("trade"); pcReplay(b.dataset.replay); }));
  // your pattern: first two trades of the day vs the rest, best / weakest hour, how fast stops are hit
  const pat = [];
  if (all.length >= 3) {
    let first = 0, rest = 0; for (const l of days.values()) l.forEach((t, i) => (i < 2 ? (first += t.pnl_rs ?? 0) : (rest += t.pnl_rs ?? 0)));
    pat.push(`Trades 1–2 of the day: <b class="${first >= 0 ? "up" : "down"}">${rs(first)}</b> · trades 3+: <b class="${rest >= 0 ? "up" : "down"}">${rs(rest)}</b>`);
    const hrs = new Map(); for (const t of all) { const h = hmIst(t.entry_at).slice(0, 2); hrs.set(h, (hrs.get(h) ?? 0) + (t.pnl_rs ?? 0)); }
    const hs = [...hrs].sort((a, b) => b[1] - a[1]);
    if (hs.length > 1) pat.push(`Best hour ${hs[0][0]}:00 (${rs(hs[0][1])}) · weakest ${hs[hs.length - 1][0]}:00 (${rs(hs[hs.length - 1][1])})`);
    const sls = all.filter((t) => t.status === "SL").map(holdMin).filter((x) => x != null);
    if (sls.length) { const a = Math.round(sls.reduce((x, y) => x + y, 0) / sls.length); pat.push(`Stop-losses hit after ${a} min on average${a <= 5 ? " — entries may be early, or the SL too tight" : ""}`); }
    const big = all.filter((t) => t.lots >= 3), small = all.filter((t) => t.lots < 3);
    if (big.length && small.length) pat.push(`3+ lots: ${rs(sum(big))} (${big.length}) · 1–2 lots: ${rs(sum(small))} (${small.length})`);
  }
  $("hist-pattern").innerHTML = pat.map((x) => `• ${x}`).join("<br>");
}
async function loadFunds() {
  let all = [];
  try { all = await pdAllTrades(PD_FROM); } catch (e) { $("fund-since").textContent = e.message; return; }
  const cap = P.rules?.capital ?? 50000, closed = all.filter((t) => t.status !== "OPEN"), today = istToday(), m0 = today.slice(0, 8) + "01";
  const sum = (l) => l.reduce((a, t) => a + (t.pnl_rs ?? 0), 0), bal = cap + sum(closed);
  $("fund-bal").textContent = `₹${num(bal, 0)}`;
  $("fund-since").innerHTML = `started ₹${num(cap, 0)} on ${esc(fmtDay(PD_FROM))} · <span class="${bal >= cap ? "up" : "down"}">${bal >= cap ? "+" : ""}${((bal / cap - 1) * 100).toFixed(1)}%</span>`;
  const byDay = new Map(); for (const t of closed) byDay.set(t.date, (byDay.get(t.date) ?? 0) + (t.pnl_rs ?? 0));
  let run = cap; const pts = [cap, ...[...byDay.entries()].sort().map(([, p]) => (run += p))];
  const lo = Math.min(...pts, cap), hi = Math.max(...pts, cap), y = (v) => 70 - ((v - lo) / Math.max(1, hi - lo)) * 60;
  $("fund-curve").innerHTML = pts.length > 1 ? `<svg viewBox="0 0 300 80" preserveAspectRatio="none"><line x1="0" x2="300" y1="${y(cap)}" y2="${y(cap)}" stroke="var(--line)" stroke-dasharray="4 4"/>
    <polyline fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts.map((v, i) => `${(i / (pts.length - 1)) * 300},${y(v)}`).join(" ")}"/></svg>` : "";
  const charges = closed.reduce((a, t) => a + (t.charges ?? (t.buy_charges == null ? 60 : 0)), 0);
  const kpi = (l, v, c = "", sub = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  const tdy = sum(closed.filter((t) => t.date === today)), mon = sum(closed.filter((t) => t.date >= m0)), all_ = sum(closed);
  $("p-kpis").innerHTML = [kpi("Available", P.account ? `₹${num(P.account.available, 0)}` : "–"), kpi("In use (open)", P.account ? `₹${num(P.account.in_use, 0)}` : "–"),
    kpi("P&amp;L today", rs(tdy), tdy >= 0 ? "up" : "down"), kpi("P&amp;L this month", rs(mon), mon >= 0 ? "up" : "down"),
    kpi("Charges paid", `₹${num(charges, 0)}`, "", `${closed.length} round trip${closed.length === 1 ? "" : "s"}`), kpi("All-time", rs(all_), all_ >= 0 ? "up" : "down")].join("");
}
/** History → "Show this day on the chart": that day's saved Nifty candles with its practice trades and alerts. */
async function pcReplay(day) {
  P.replayDay = day; PC.key = null;
  await pcLoadClosed(day);
}
pdTab(PT.tab, false);
function renderPracticeState(st) {
  P.trades = st.trades ?? []; P.hasOpen = P.trades.some((t) => t.status === "OPEN"); P.account = st.account; P.realised = st.realised ?? 0; P.rules = st.rules;
  $("p-blocked").classList.toggle("hidden", !st.blocked);
  $("p-blocked").textContent = st.blocked ? `🔒 ${st.blocked}` : "";
  pcTrades(); renderPositions(); renderOrders(); pdLive(); renderTicket();
  if (P.closed) $("pd-chips").innerHTML = ""; else pdChips();
  if (!$("pt-hist").classList.contains("hidden")) loadFunds();
  const kpi = (l, v, c = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b></div>`;
  const g = st.guard ?? {}, day = g.day && g.day.date === st.date ? g.day : null, lim = { ...GUARD_DEFAULTS, ...(g.limits ?? {}) };
  const locked = Boolean(g.lock) || day?.locked_by_app;
  const R = (x) => `₹${num(x, 0)}`;
  $("g-status").className = `pill ${locked ? "err" : "ok"}`;
  $("g-status").textContent = locked ? "🔒 F&O locked" : "🟢 watching";
  $("g-kpis").innerHTML = [
    kpi("Real P&L today", day ? rs(day.pnl ?? 0) : "–", (day?.pnl ?? 0) >= 0 ? "up" : "down"),
    kpi("Loss room left", `₹${num(Math.max(0, (day?.cap ?? lim.loss_limit) + (day?.pnl ?? 0)), 0)}`),
    kpi("Trades today", `${day?.trades ?? 0} / ${lim.max_trades}`),
    kpi("Best today", day ? rs(day.peak ?? 0) : "–", (day?.peak ?? 0) > 0 ? "up" : ""),
    kpi("Profit floor", day?.floor != null ? `+₹${num(day.floor, 0)}` : "off"),
    kpi("Month so far", day?.mtd != null ? `${rs(Math.round(day.mtd + (day.pnl ?? 0)))} / +₹${num(lim.month_target ?? 15000, 0)}` : "–",
      day?.mtd != null && day.mtd + (day.pnl ?? 0) < 0 ? "down" : "up"),
    kpi("Month floor", day?.mfloor != null ? `+₹${num(day.mfloor, 0)}` : "off"),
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
    </table></div>` : `<p class="hint">No server waiting to pair.</p>`;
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
  const LABELS = ["Real account · today", "Practice · today", "Trend Rider · month"];
  const now = new Date(), wk = now.toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" });
  $("ov-sub").textContent = `${now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" })} · ${
    foOpen() ? (istHm() < "15:30" ? "Market open" : "F&O open till 15:45") : "Market closed"} · updated ${istHm()}`;
  const tiles = [null, null, null];
  const today = istToday(), m0 = today.slice(0, 8) + "01";
  try { // 3. paper: Trend Rider this month
    const st = (await config("settings")) ?? {}, from = [m0, String(st.paper_start ?? m0)].sort().pop();
    const [trades, todays] = await Promise.all([rows(sb.from("signals").select("pnl_rs").in("status", CLOSED).gte("date", from)),
      rows(sb.from("signals").select("status").eq("date", today))]);
    const tot = trades.reduce((a, t) => a + (t.pnl_rs ?? 0), 0), wins = trades.filter((t) => (t.pnl_rs ?? 0) > 0).length;
    tiles[2] = tile(LABELS[2], rupee(tot), `${trades.length} trade${trades.length === 1 ? "" : "s"}${trades.length ? ` · ${Math.round((wins / trades.length) * 100)}% won` : ""} · today ${todays.length ? `${todays.length} setup${todays.length === 1 ? "" : "s"}` : "no setup"}`,
      tot >= 0 ? "up" : "down", "results");
  } catch (e) { console.error(e); }
  sdWhy(); // Signal Desk: today's alerts are in the "Signals today" card; the "why no signal" note under it
  let gs = null;
  try { gs = await trader("state"); } catch (e) { console.error(e); }
  if (gs) {
    const g = gs.guard ?? {}, lim = { ...GUARD_DEFAULTS, ...(g.limits ?? {}) };
    const day = g.day && g.day.date === gs.date ? g.day : null, pnl = day?.pnl ?? 0;
    const lockedNow = Boolean(g.lock) || day?.locked_by_app;
    tiles[0] = tile(LABELS[0], day ? rupee(pnl) : "₹0",
      `${lockedNow ? "🔒 " : ""}${day?.trades ?? 0}/${lim.max_trades} trades · loss room ₹${num(Math.max(0, (day?.cap ?? lim.loss_limit) + pnl), 0)}${day?.mtd != null ? ` · month ${rs(Math.round(day.mtd + pnl))}` : ""}`, pnl >= 0 ? "up" : "down", "guard");
    tiles[1] = tile(LABELS[1], rupee(gs.realised ?? 0), `${gs.trades.length} trade${gs.trades.length === 1 ? "" : "s"} · balance ₹${num(gs.account?.balance ?? 0, 0)}`, (gs.realised ?? 0) >= 0 ? "up" : "down", "practice");
    const pr = gs.protect ?? {};
    const ex = (pr.executors ?? []).find((e) => e.paired);
    const ago = ex?.last_seen ? Math.round((Date.now() - Date.parse(ex.last_seen)) / 1000) : null;
    $("ov-conn-ex").className = `dot ${!ex ? "err" : ago != null && ago < 120 ? "ok" : ""}`;
    $("ov-conn-ex").textContent = !ex ? "Guard server not paired" : ago != null && ago < 120 ? "Guard server online" : foOpen() ? "Guard server offline" : "Guard server idle (market closed)";
    OVA.guard = !ex ? "Guard server is not paired — auto-protect is off." : foOpen() && !(ago != null && ago < 120) ? "Guard server is offline — auto-protect isn't checking." : null;
    OVA.lock = lockedNow ? "🔒 F&O is locked for today — a rule was hit. It unlocks next trading morning." : null;
  }
  ovAlert();
  $("ov-tiles").innerHTML = tiles.map((t, i) => t ?? tile(LABELS[i], "–", "&nbsp;")).join("");
  document.querySelectorAll("#ov-tiles .tile[data-go]").forEach((el) => {
    el.onclick = () => showTab(el.dataset.go);
    el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showTab(el.dataset.go); } };
  });
}
// Overview banner: only when something needs you (Upstox login, guard server, F&O lock). Display only.
const OVA = { up: null, guard: null, lock: null };
function ovAlert() {
  const msg = OVA.up ?? OVA.guard ?? OVA.lock;
  $("ov-alert").classList.toggle("hidden", !msg);
  $("ov-alert").classList.toggle("info", !OVA.up && !OVA.guard && Boolean(OVA.lock));
  $("ov-alert-txt").textContent = msg ?? "";
  $("ov-alert-go").textContent = OVA.up ? "Connect" : OVA.guard ? "Open" : "Details";
  $("ov-alert-go").onclick = () => (OVA.up || OVA.guard ? openSettings("conn") : showTab("account", "today"));
}
/** Signal Desk "why no signal" (saved at 15:33 by sigdesk): shown under the Signals card once the market is closed, when that day had no alert. */
async function sdWhy() {
  const box = $("sd-why");
  try {
    const n = await config("sigdesk_day");
    if (!n?.date || marketOpen()) { box.classList.add("hidden"); return; }
    const alerts = (await rows(sb.from("signal_alerts").select("id").eq("date", n.date))).length;
    const bias = n.morning === "UP" ? "↑" : n.morning === "DOWN" ? "↓" : "none";
    const bl = n.blocked ?? [];
    box.innerHTML = `<b>${esc(n.date === istToday() ? "Today" : fmtDay(n.date))}</b> · 09:20 bias ${bias} · ${bl.length
      ? `${bl.length} setup${bl.length === 1 ? "" : "s"} blocked: ${bl.map((b) => `${esc(b.kind)} ${b.dir === "LONG" ? "↑" : "↓"} ${esc(b.time)} (${esc(b.why)})`).join("; ")}`
      : alerts ? `${alerts} alert${alerts === 1 ? "" : "s"}` : "no setup formed"}`;
    box.classList.remove("hidden");
  } catch (e) { console.warn(e); box.classList.add("hidden"); }
}

if (new URLSearchParams(location.search).get("upstox") === "ok") {
  history.replaceState(null, "", location.pathname);
}

// =====================================================================
// SETTINGS (owner, 2 Dec 2026): broker connection, profile, my rules (tighten now / loosen next month), Telegram, theme
// =====================================================================
$("btn-settings").onclick = () => acTab(acCur === "settings" ? "today" : "settings");
$("ov-conn").onclick = () => openSettings("conn");

// =====================================================================
// ACCOUNT → JOURNAL (owner, 6 Dec 2026): the real account's saved days, trades and orders. Read-only display.
// =====================================================================
const JR = { range: "month" };
const LOCK_TXT = { TARGET: "🎯 target", LOSS: "🛑 loss cap", FLOOR: "🔐 profit floor", MAX_TRADES: "🔢 trade limit", MONTH_TARGET: "🎯 month target", GIVEBACK: "↩ giveback" };
document.querySelectorAll("#jr-range button").forEach((b) => (b.onclick = () => { JR.range = b.dataset.r; document.querySelectorAll("#jr-range button").forEach((x) => x.classList.toggle("on", x === b)); loadJournal(); }));
const hm = (s) => (s ? String(s).slice(11, 16) : "");
async function loadJournal() {
  const today = istToday(), m0 = today.slice(0, 8) + "01", lm0 = shiftDate(m0, -1).slice(0, 8) + "01";
  const [from, to] = JR.range === "month" ? [m0, today] : JR.range === "last" ? [lm0, shiftDate(m0, -1)] : ["2000-01-01", today];
  let days, trades, orders;
  try {
    [days, trades, orders] = await Promise.all([
      rows(sb.from("real_days").select("*").gte("date", from).lte("date", to).order("date", { ascending: false })),
      rows(sb.from("real_trades").select("*").gte("date", from).lte("date", to).order("date").order("seq")),
      rows(sb.from("real_orders").select("date,order_id,placed_at,symbol,txn,order_type,qty,filled_qty,price,trigger_price,avg_price,status,history").gte("date", from).lte("date", to).order("placed_at")),
    ]);
  } catch (e) { $("jr-days").innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  const by = (l) => { const m = new Map(); for (const x of l) m.set(x.date, [...(m.get(x.date) ?? []), x]); return m; };
  const tByDay = by(trades), oByDay = by(orders);
  const tot = days.reduce((a, d) => a + (d.pnl ?? 0), 0), green = days.filter((d) => (d.pnl ?? 0) > 0).length;
  const closed = trades.filter((t) => t.pnl != null), won = closed.filter((t) => t.pnl > 0);
  const kpi = (l, v, c = "", sub = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  $("jr-kpis").innerHTML = [kpi("P&amp;L (gross)", days.length ? rs(tot) : "–", tot >= 0 ? "up" : "down", `${days.length} day${days.length === 1 ? "" : "s"}`),
    kpi("Green days", days.length ? `${green} / ${days.length}` : "–"),
    kpi("Trades won", closed.length ? `${Math.round((won.length / closed.length) * 100)}%` : "–", "", `${won.length} of ${closed.length}`),
    kpi("Locked days", `${days.filter((d) => d.lock_reason).length}`)].join("");
  const maxAbs = Math.max(1, ...days.map((d) => Math.abs(d.pnl ?? 0)));
  const nm = (s) => esc(String(s ?? "").replace(/^(NIFTY|BANKNIFTY|SENSEX|FINNIFTY)\d{2}[A-Z0-9]{3}(\d+)(CE|PE)$/, "$1 $2 $3"));
  $("jr-days").innerHTML = days.length ? days.map((d) => {
    const tl = tByDay.get(d.date) ?? [], ol = oByDay.get(d.date) ?? [], w = tl.filter((t) => (t.pnl ?? 0) > 0).length, p = d.pnl ?? 0;
    return `<button class="day-row" data-jd="${d.date}"><b>${esc(fmtDay(d.date))}</b><b class="${p >= 0 ? "up" : "down"}">${rs(p)}</b>
      <span class="hint">${d.trades == null && !tl.length ? "trades not counted" : `${d.trades ?? tl.length} trade${(d.trades ?? tl.length) === 1 ? "" : "s"}`}${tl.length ? ` · ${w} won / ${tl.length - w} lost` : ""}${d.peak != null ? ` · best ${rs(d.peak)}` : ""}${d.lock_reason ? ` · ${LOCK_TXT[d.lock_reason] ?? esc(d.lock_reason)}` : ""}</span><span class="hint">›</span>
      <span class="bar" style="width:${Math.round((Math.abs(p) / maxAbs) * 100)}%;background:color-mix(in srgb, var(${p >= 0 ? "--up" : "--down"}) 35%, transparent)"></span></button>
      <div class="day-detail hidden" id="jd-${d.date}">
        ${tl.map((t) => { const held = t.entry_at && t.exit_at ? Math.max(0, Math.round((Date.parse(t.exit_at.replace(" ", "T")) - Date.parse(t.entry_at.replace(" ", "T"))) / 60000)) : null;
          return `<div class="ord"><span class="tm">${hm(t.entry_at)}</span><div><div class="t">${nm(t.symbol)} · ${t.qty ?? ""} qty</div>
          <div class="m">${num(t.entry_price)} → ${t.exit_price != null ? num(t.exit_price) : "open"}${t.exit_at ? ` · out ${hm(t.exit_at)}` : ""}${held != null ? ` · ${held} min` : ""}</div></div>
          <div class="r"><b class="${(t.pnl ?? 0) >= 0 ? "up" : "down"}">${t.pnl != null ? rs(t.pnl) : "–"}</b></div></div>`; }).join("") || `<p class="hint">No trade details saved for this day.</p>`}
        ${ol.length ? `<details class="breakdown"><summary>Orders (${ol.length})${ol.some((o) => o.history?.length) ? " · stop-loss changes" : ""}</summary>
          ${ol.map((o) => `<div class="ord"><span class="tm">${hm(o.placed_at)}</span><div><div class="t">${esc(o.txn ?? "")} ${nm(o.symbol)} · ${o.qty ?? ""}</div>
            <div class="m">${esc(o.order_type ?? "")}${o.trigger_price ? ` · trigger ${num(o.trigger_price)}` : ""}${o.avg_price ? ` · filled @ ${num(o.avg_price)}` : o.price ? ` @ ${num(o.price)}` : ""}${o.history?.length > 1 ? ` · modified ${o.history.length - 1}×` : ""}</div></div>
            <div class="r"><span class="pill ${/complete/i.test(o.status ?? "") ? "ok" : /reject|cancel/i.test(o.status ?? "") ? "" : "warn"}">${esc(o.status ?? "")}</span></div></div>`).join("")}</details>` : ""}
      </div>`; }).join("") : `<p class="hint">No saved trading days in this period.</p>`;
  document.querySelectorAll("#jr-days .day-row").forEach((b) => (b.onclick = () => $(`jd-${b.dataset.jd}`).classList.toggle("hidden")));
}

// Account → Reports → Research: Angel One index-option calls, paper-tracked by the server (read-only here)
const RC = { v: "b", rows: [] };
document.querySelectorAll("#rc-var button").forEach((b) => (b.onclick = () => { RC.v = b.dataset.v; document.querySelectorAll("#rc-var button").forEach((x) => x.classList.toggle("on", x === b)); rcRender(); }));
$("btn-rc-refresh").onclick = () => loadResearch();
async function loadResearch() {
  try {
    const [calls, lst] = await Promise.all([
      rows(sb.from("research_calls").select("*").order("posted_at", { ascending: false }).limit(500)),
      rows(sb.from("app_config").select("value").eq("key", "research_listener")),
    ]);
    RC.rows = calls;
    const l = lst[0]?.value, age = l?.last_seen ? (Date.now() - Date.parse(l.last_seen)) / 60000 : null;
    $("rc-listener").innerHTML = l ? `Listener ${age != null && age < 12 ? `<span class="pill ok">online</span>` : `<span class="pill warn">offline</span>`} · ${esc(new Date(l.last_seen).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }))}`
      : `Listener not connected yet — set it up on the Oracle server (oracle/install_research.sh).`;
    rcRender();
  } catch (e) { $("rc-list").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
function rcRender() {
  const all = RC.rows.filter((r) => !r.deleted || r.sim?.entry === "FILLED"), v = RC.v;
  const filled = all.filter((r) => r.sim?.entry === "FILLED"), decided = all.filter((r) => ["FILLED", "NOT_FILLED"].includes(r.sim?.entry));
  const done = filled.filter((r) => r.sim?.[v] && r.sim[v].status !== "OPEN"), wins = done.filter((r) => r.sim[v].pnl_lot > 0);
  const net = done.reduce((a, r) => a + r.sim[v].pnl_lot, 0);
  const avg = (l) => (l.length ? l.reduce((a, r) => a + r.sim[v].pnl_lot, 0) / l.length : null);
  const aw = avg(wins), al = avg(done.filter((r) => r.sim[v].pnl_lot <= 0));
  const claimed = all.filter((r) => r.book_pct != null);
  const kpi = (l, val, c = "", sub = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${val}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  $("rc-kpis").innerHTML = [
    kpi("Net per lot", done.length ? rs(net) : "–", net >= 0 ? "up" : "down", `${done.length} closed · after charges`),
    kpi("Won", done.length ? `${Math.round((wins.length / done.length) * 100)}%` : "–", "", `${wins.length} of ${done.length}`),
    kpi("Avg win / loss", done.length ? `${aw != null ? rs(aw) : "–"} / ${al != null ? rs(al) : "–"}` : "–"),
    kpi("Filled", decided.length ? `${Math.round((filled.length / decided.length) * 100)}%` : "–", "", `${filled.length} of ${decided.length} calls`),
  ].join("");
  // patterns: by index, CE/PE, hour of call; claimed vs measured
  const grp = (f) => { const m = new Map(); for (const r of done) { const k = f(r); const g = m.get(k) ?? { n: 0, w: 0, p: 0 }; g.n++; g.w += r.sim[v].pnl_lot > 0 ? 1 : 0; g.p += r.sim[v].pnl_lot; m.set(k, g); } return [...m].sort(); };
  const line = (t, l) => l.length ? `<div class="hint"><b>${t}:</b> ${l.map(([k, g]) => `${esc(k)} ${g.w}/${g.n} ${rs(g.p)}`).join(" · ")}</div>` : "";
  const hr = (r) => `${new Date(Date.parse(r.posted_at) + 330 * 60000).toISOString().slice(11, 13)}:00`;
  const mae = filled.filter((r) => r.sim?.mae_pct != null), avgMae = mae.length ? mae.reduce((a, r) => a + r.sim.mae_pct, 0) / mae.length : null;
  $("rc-break").innerHTML = line("Index", grp((r) => r.underlying)) + line("Type", grp((r) => r.opt_type)) + line("Call time", grp(hr)) +
    (avgMae != null ? `<div class="hint"><b>Average worst dip after entry:</b> ${avgMae.toFixed(1)}%</div>` : "") +
    (claimed.length ? `<div class="hint"><b>Book Profit claims:</b> ${claimed.length} · channel average +${(claimed.reduce((a, r) => a + +r.book_pct, 0) / claimed.length).toFixed(1)}% vs measured (A) ${(() => { const m = claimed.filter((r) => r.sim?.a?.pct != null); return m.length ? `${(m.reduce((a, r) => a + r.sim.a.pct, 0) / m.length).toFixed(1)}%` : "–"; })()}</div>` : "");
  const ST = { WAITING: "waiting for entry", NOT_FILLED: "not filled in 30 min", OPEN: "open", CLOSED: "closed", REVIEW: "needs review" };
  $("rc-count").textContent = `${all.length} call${all.length === 1 ? "" : "s"}`;
  $("rc-list").innerHTML = RC.rows.length ? RC.rows.map((r) => {
    const s = r.sim, x = s?.[v], when = new Date(r.posted_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
    const exp = new Date(r.expiry + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
    const res = x && x.status !== "OPEN" ? `<b class="${x.pnl_lot >= 0 ? "up" : "down"}">${rs(x.pnl_lot)}</b>` : `<span class="pill ${r.status === "REVIEW" ? "warn" : ""}">${ST[r.status] ?? esc(r.status)}</span>`;
    return `<div class="ord"><span class="tm">${esc(when)}</span><div><div class="t">${esc(r.underlying)} ${esc(exp)} ${num(r.strike)} ${esc(r.opt_type)}${r.edited ? ` <span class="pill warn">edited</span>` : ""}${r.deleted ? ` <span class="pill warn">deleted</span>` : ""}</div>
      <div class="m">entry ${num(r.entry_lo)}–${num(r.entry_hi)} · target ${num(r.target)} · SL ${num(r.sl)}${s?.fill ? ` · filled ${num(s.fill.price)}${s.fill.slip_pct > 0 ? ` (+${s.fill.slip_pct}%)` : ""}` : ""}${x && x.status !== "OPEN" ? ` · ${esc(x.status)} ${num(x.exit_price)}` : ""}${r.book_price != null ? ` · channel booked ${num(r.book_price)}` : ""}${r.note ? ` · ${esc(r.note)}` : ""}</div></div>
      <div class="r">${res}</div></div>`; }).join("") : `<p class="hint">No research calls yet.</p>`;
}

// Account → Reports → Coach (owner approved 6 Dec 2026, phase 2 built 20 Dec 2026): payoff, patterns, best/worst per trade. Read-only.
const CO = { range: "month", rows: [], prac: [] };
document.querySelectorAll("#co-range button").forEach((b) => (b.onclick = () => { CO.range = b.dataset.r; document.querySelectorAll("#co-range button").forEach((x) => x.classList.toggle("on", x === b)); loadCoach(); }));
$("btn-co-refresh").onclick = () => loadCoach();
async function loadCoach() {
  const from = CO.range === "month" ? istToday().slice(0, 8) + "01" : "2000-01-01";
  try {
    [CO.rows, CO.prac] = await Promise.all([
      rows(sb.from("real_trades").select("date,seq,symbol,qty,entry_at,exit_at,entry_price,exit_price,pnl,mfe_rs,mae_rs,flags").gte("date", from).order("date", { ascending: false }).order("seq")),
      rows(sb.from("practice_trades").select("pnl_rs").gte("date", from).not("pnl_rs", "is", null)),
    ]);
    CO.rows.sort((x, y) => (x.date === y.date ? x.seq - y.seq : x.date < y.date ? 1 : -1)); // newest day first, trades in order
    coRender();
  } catch (e) { $("co-list").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
const coStrength = (n) => (n >= 30 ? "strong" : n >= 10 ? "moderate" : "weak");
function coPayoff(p) {
  const w = p.filter((x) => x > 0), l = p.filter((x) => x <= 0), avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const aw = avg(w), al = avg(l), ratio = aw != null && al != null && al < 0 ? aw / -al : null;
  return { n: p.length, won: p.length ? (w.length / p.length) * 100 : 0, aw, al, be: ratio != null ? 100 / (1 + ratio) : null, per: avg(p) ?? 0 };
}
function coRender() {
  const closed = CO.rows.filter((t) => t.pnl != null), p = coPayoff(closed.map((t) => t.pnl));
  const kpi = (l, v, c = "", sub = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  $("co-kpis").innerHTML = [
    kpi("Won", p.n ? `${Math.round(p.won)}%` : "–", p.be != null && p.won >= p.be ? "up" : "down", p.be != null ? `needs ${Math.round(p.be)}% to break even` : ""),
    kpi("Avg win / loss", p.n ? `<bdi style="white-space:nowrap">${p.aw != null ? rs(p.aw) : "–"}</bdi> / <bdi style="white-space:nowrap">${p.al != null ? rs(p.al) : "–"}</bdi>` : "–"),
    kpi("Per trade", p.n ? rs(p.per) : "–", p.per >= 0 ? "up" : "down", `${p.n} trades · ${coStrength(p.n)}`),
    kpi("Total", p.n ? rs(closed.reduce((s, t) => s + t.pnl, 0)) : "–", closed.reduce((s, t) => s + t.pnl, 0) >= 0 ? "up" : "down"),
  ].join("");
  const grp = (label, l) => (l.length ? `<div class="hint"><b>${label}:</b> ${l.length} trade${l.length === 1 ? "" : "s"} · ${l.filter((t) => t.pnl > 0).length} won · ${rs(l.reduce((s, t) => s + t.pnl, 0))} <span class="pill">${coStrength(l.length)}</span></div>` : "");
  const has = (t, f) => (t.flags ?? []).includes(f);
  const seq = [1, 2, 3].map((k) => [k, closed.filter((t) => (k === 3 ? t.seq >= 3 : t.seq === k))]).filter(([, l]) => l.length);
  const pp = coPayoff(CO.prac.map((x) => +x.pnl_rs));
  $("co-break").innerHTML = seq.map(([k, l]) => grp(k === 3 ? "Trade 3 and later" : `Trade ${k} of the day`, l)).join("") +
    grp("Within 10 min of a loss", closed.filter((t) => has(t, "QUICK_AFTER_LOSS"))) + grp("More lots than the trade before", closed.filter((t) => has(t, "BIGGER_SIZE"))) +
    grp("Cut a winner (closed under half its best)", closed.filter((t) => has(t, "CUT_WINNER"))) + grp("Was up ₹300+, closed in loss", closed.filter((t) => has(t, "GREEN_TO_RED"))) +
    (pp.n ? `<div class="hint"><b>Practice:</b> ${pp.n} trades · won ${Math.round(pp.won)}% · avg win ${pp.aw != null ? rs(pp.aw) : "–"} / loss ${pp.al != null ? rs(pp.al) : "–"} · ${rs(pp.per)} per trade <span class="pill">${coStrength(pp.n)}</span></div>` : "");
  const FL = { QUICK_AFTER_LOSS: "10 min after loss", BIGGER_SIZE: "more lots", CUT_WINNER: "cut winner", GREEN_TO_RED: "green → red" };
  $("co-count").textContent = `${CO.rows.length} trade${CO.rows.length === 1 ? "" : "s"}`;
  $("co-list").innerHTML = CO.rows.length ? CO.rows.map((t) => `<div class="ord"><span class="tm">${esc(new Date(t.date + "T12:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }))}<br>${esc(String(t.entry_at ?? "").slice(11, 16))}</span>
      <div><div class="t">#${t.seq} ${esc(shSym(t.symbol))} · ${t.qty ?? ""} qty ${(t.flags ?? []).map((f) => `<span class="pill warn">${FL[f] ?? esc(f)}</span>`).join(" ")}</div>
      <div class="m">${t.mfe_rs != null ? `best ${rs(t.mfe_rs)} · worst ${rs(t.mae_rs)}` : "not measured (under a minute)"}</div></div>
      <div class="r"><b class="${(t.pnl ?? 0) >= 0 ? "up" : "down"}">${t.pnl != null ? rs(t.pnl) : "open"}</b></div></div>`).join("") : `<p class="hint">No real trades in this period.</p>`;
}

// Account → Reports → Shadow: the owner's real trades replayed per 1 lot with plans A/B/C, computed by the server after close
const SH = { v: "A", rows: [] };
document.querySelectorAll("#sh-var button").forEach((b) => (b.onclick = () => { SH.v = b.dataset.v; document.querySelectorAll("#sh-var button").forEach((x) => x.classList.toggle("on", x === b)); shRender(); }));
$("btn-sh-refresh").onclick = () => loadShadow();
async function loadShadow() {
  try {
    SH.rows = (await rows(sb.from("trade_shadow").select("*").order("date", { ascending: false }).order("seq", { ascending: false }).limit(500)))
      .sort((a, b) => (a.date === b.date ? b.seq - a.seq : a.date < b.date ? 1 : -1)); // newest first
    shRender();
  }
  catch (e) { $("sh-list").innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
/** "NIFTY26D1526000CE" → "NIFTY 15 Dec 26000 CE"; "MIDCPNIFTY26DEC14800CE" → "MIDCPNIFTY Dec 14800 CE". */
function shSym(s) {
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  let m = /^([A-Z]+?)(\d{2})([1-9OND])(\d{2})(\d+)(CE|PE)$/.exec(s ?? "");
  if (m) return `${m[1]} ${+m[4]} ${M[{ O: 9, N: 10, D: 11 }[m[3]] ?? +m[3] - 1]} ${m[5]} ${m[6]}`;
  m = /^([A-Z]+?)(\d{2})([A-Z]{3})(\d+)(CE|PE)$/.exec(s ?? "");
  return m ? `${m[1]} ${m[3][0]}${m[3].slice(1).toLowerCase()} ${m[4]} ${m[5]}` : s ?? "";
}
function shRender() {
  const v = SH.v, okRows = SH.rows.filter((r) => r.status === "OK" && r.plans?.[v]);
  const plan = (r) => r.plans[v].rs, you = (r) => r.you.rs, sum = (l, f) => l.reduce((a, r) => a + f(r), 0);
  const pNet = sum(okRows, plan), yNet = sum(okRows, you), pWin = okRows.filter((r) => plan(r) > 0).length;
  const first = okRows.length ? okRows[okRows.length - 1].date : null;
  const since = first ? `since ${new Date(first + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" })}` : "";
  const kpi = (l, val, c = "", sub = "") => `<div class="kpi"><span>${l}</span><b class="${c}">${val}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
  const ud = (x) => (x >= 0 ? "up" : "down");
  $("sh-kpis").innerHTML = okRows.length ? [
    kpi(`Plan ${v}`, rs(pNet), ud(pNet), `${okRows.length} trades · ${since}`),
    kpi("You, same trades", rs(yNet), ud(yNet), "per 1 lot · after charges"),
    kpi("Difference", rs(pNet - yNet), ud(pNet - yNet), `plan ${v} − you`),
    kpi(`Plan ${v} won`, `${Math.round((pWin / okRows.length) * 100)}%`, "", `${pWin} of ${okRows.length}`),
  ].join("") : kpi(`Plan ${v}`, "–", "", "no trades yet");
  // patterns: first trade of the day vs after a win / a loss (your result), size, entry time, how the plan exited
  const asc = okRows.slice().reverse(), prev = new Map();
  for (let i = 0; i < asc.length; i++) prev.set(asc[i], i && asc[i - 1].date === asc[i].date ? (you(asc[i - 1]) > 0 ? "after a win" : "after a loss") : "first of day");
  const grp = (f, order) => { const m = new Map(); for (const r of okRows) { const k = f(r); const g = m.get(k) ?? { n: 0, p: 0, y: 0 }; g.n++; g.p += plan(r); g.y += you(r); m.set(k, g); }
    return order.filter((k) => m.has(k)).map((k) => [k, m.get(k)]); };
  const line = (t, l) => l.length ? `<div class="hint"><b>${t}:</b> ${l.map(([k, g]) => `${esc(k)} ${g.n} · you ${rs(g.y)} / plan ${rs(g.p)}`).join(" · ")}</div>` : "";
  const ex = (w) => okRows.filter((r) => r.plans[v].why === w).length;
  $("sh-break").innerHTML = okRows.length ? line("Trade", grp((r) => prev.get(r), ["first of day", "after a win", "after a loss"])) +
    line("Size", grp((r) => (r.lots > 1 ? "2+ lots" : "1 lot"), ["1 lot", "2+ lots"])) +
    line("Entry", grp((r) => (r.entry_time < "10:00" ? "before 10:00" : r.entry_time < "12:00" ? "10:00–12:00" : "after 12:00"), ["before 10:00", "10:00–12:00", "after 12:00"])) +
    `<div class="hint"><b>Plan ${v} exits:</b> target ${ex("TARGET")} · stop ${ex("STOP")} · time ${ex("TIME")}</div>` : "";
  const W = { TARGET: "target", STOP: "stop", TIME: "time" };
  $("sh-count").textContent = `${SH.rows.length} trade${SH.rows.length === 1 ? "" : "s"}`;
  $("sh-list").innerHTML = SH.rows.length ? SH.rows.map((r) => {
    const when = `${new Date(r.date + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" })} ${esc(r.entry_time ?? "")}`;
    const lots = r.lots != null ? ` · ${num(r.lots, 0)} lot${r.lots == 1 ? "" : "s"}` : "";
    if (r.status !== "OK" || !r.plans?.[v]) return `<div class="ord"><span class="tm">${when}</span><div><div class="t">${esc(shSym(r.symbol))}${lots}</div>
      <div class="m">${esc(r.reason ?? "not compared")}</div></div><div class="r"><span class="pill">skipped</span></div></div>`;
    const p = r.plans[v], y = r.you;
    return `<div class="ord"><span class="tm">${when}</span><div><div class="t">${esc(shSym(r.symbol))}${lots}</div>
      <div class="m">entry ${num(r.entry)} · you out ${esc(y.at)} at ${num(y.exit)} (${rs(y.rs)}) · plan ${W[p.why] ?? esc(p.why)} ${esc(p.at)} at ${num(p.exit)}</div></div>
      <div class="r"><b class="${ud(p.rs)}">${rs(p.rs)}</b></div></div>`; }).join("") : `<p class="hint">No real trades yet — the 15:50 journal adds them each day.</p>`;
}

// Practice → Trade: today's Signal Desk alerts as chips above the chart (tap a running one = "Practise this")
function pdChips() {
  const box = $("pd-chips"), list = P.sig ?? [];
  box.innerHTML = list.length ? list.slice().reverse().map((a) => { const r = sdTrack(a), run = r.status === "RUNNING" && a.option_key;
    return `<button class="chip ${a.dir === "LONG" ? "long" : "short"}" data-id="${a.id}" ${run ? "" : "disabled"} title="${run ? "Practise this alert" : esc(r.status)}">
      <b>${esc(a.kind)} ${sdArrow(a.dir)}</b><span>${esc(a.time)}${a.strike ? ` · ${num(a.strike, 0)} ${esc(a.option_type)}` : ""}</span>
      <em class="${r.pts > 0 ? "up" : r.pts < 0 ? "down" : ""}">${r.status === "RUNNING" ? (r.pts != null ? sdPts(r.pts) : "running") : esc(r.status)}${r.pts != null && r.status !== "RUNNING" ? ` ${sdPts(r.pts)}` : ""}</em></button>`; }).join("") : "";
  box.querySelectorAll(".chip:not([disabled])").forEach((b) => (b.onclick = () => practiseAlert(list.find((a) => a.id === +b.dataset.id))));
}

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
  if ($("rules-fixed")) $("rules-fixed").innerHTML = `Profit floor never below +₹${num(f.floor, 0)} · good-day rule: after a day of +₹${num(f.good_day, 0)} or more, the cap is ${Math.round(f.good_pct * 100)}% of that profit (never below ₹${num(f.cap_min, 0)}) ·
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

// ---------- Backup (owner, 2 Dec 2026): CSVs of the data that can't be rebuilt, in one ZIP made in the browser (no upload anywhere)
function csv(rows) {
  if (!rows.length) return "";
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v) => { if (v == null) return ""; const s = typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return "﻿" + [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\r\n"); // BOM: Excel reads ₹ and − correctly
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** Minimal ZIP (stored, no compression) — files: [{name, text}]. */
function zip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let off = 0;
  const d = new Date(), dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.text), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dosT, true); h.setUint16(12, dosD, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dosT, true); c.setUint16(14, dosD, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + data.length;
  }
  const size = central.reduce((a, p) => a + p.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: "application/zip" });
}
$("btn-backup").onclick = async () => {
  const b = $("btn-backup"); b.disabled = true; $("backup-msg").textContent = "Collecting…";
  try {
    const all = (t, order) => rows(sb.from(t).select("*").order(order).limit(100000));
    const [days, trades, prac, sig, orders, events, cfgRows] = await Promise.all([all("real_days", "date"), all("real_trades", "date"), all("practice_trades", "id"),
      all("signal_alerts", "id"), all("real_orders", "date"), all("practice_events", "id"), rows(sb.from("app_config").select("key,value,updated_at").in("key", ["settings", "rules_pending", "month_lock"]))]);
    const settings = cfgRows.flatMap((r) => r.key === "settings" ? Object.entries(r.value ?? {}).map(([k, v]) => ({ section: "settings", key: k, value: v, updated_at: r.updated_at }))
      : [{ section: r.key, key: "", value: r.value, updated_at: r.updated_at }]);
    const today = istToday();
    const files = [
      { name: "real_days.csv", text: csv(days) }, { name: "real_trades.csv", text: csv(trades) }, { name: "practice_trades.csv", text: csv(prac) },
      { name: "signal_alerts.csv", text: csv(sig) }, { name: "rules_and_settings.csv", text: csv(settings) },
      { name: "real_orders.csv", text: csv(orders) }, { name: "practice_sl_changes.csv", text: csv(events) },
      { name: "README.txt", text: `Nifty Desk backup · ${today}\r\nreal_days: ${days.length} · real_trades: ${trades.length} · practice_trades: ${prac.length} · signal_alerts: ${sig.length} · real_orders: ${orders.length} · practice_sl_changes: ${events.length}\r\nTimes ending in Z are UTC (add 5:30 for IST).\r\n` },
    ];
    const url = URL.createObjectURL(zip(files)), a = document.createElement("a");
    a.href = url; a.download = `nifty-desk-backup-${today}.zip`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    $("backup-msg").textContent = `✅ Saved nifty-desk-backup-${today}.zip — ${days.length} journal days, ${trades.length} real trades, ${prac.length} practice trades, ${sig.length} alerts.`;
  } catch (e) { $("backup-msg").textContent = `⛔ ${e.message}`; }
  finally { b.disabled = false; }
};

// Reload button (sidebar): fetch the newest app files and restart — the home-screen app has no browser reload.
$("btn-reload").onclick = $("btn-reload2").onclick = async () => {
  $("btn-reload").classList.add("spin"); $("btn-reload").disabled = true; $("btn-reload2").disabled = true;
  try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch { /* reload anyway */ }
  location.reload();
};

// Home-screen web app: cache the app's own files for a fast start (live data is never cached — see sw.js).
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("service worker not registered:", e.message));
}
