// Nifty Desk service worker: caches ONLY the app's own files (page, styles, scripts, icons) so the home-screen app opens fast.
// Network first: a new version is always picked up when online; the cache is just the offline fallback.
// Prices, Supabase and Upstox requests (other origins) are never touched or cached.
const CACHE = "nifty-desk-v10";
const SHELL = ["./", "index.html", "style.css", "app.js", "live.js", "config.js", "manifest.webmanifest", "icons/icon-192.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return; // live data: straight to the network
  e.respondWith(
    // "no-cache": always ask the server (cheap check), so a reload never gets a stale copy from the browser's cache
    fetch(e.request.mode === "navigate" ? e.request : new Request(e.request, { cache: "no-cache" })).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((m) => m ?? caches.match("index.html"))),
  );
});
