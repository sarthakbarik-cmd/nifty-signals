// owner 25 Dec 2026: research (backtests) uses the long-lived, read-only Upstox Analytics token, so it runs
// without the daily login (holidays, weekends, nights). Falls back to the daily login token if the Analytics token
// is missing or rejected. Live functions (trader, sigdesk) do NOT use this: they keep the daily login.
// deno-lint-ignore no-explicit-any
export async function researchToken(db: any): Promise<string | null> {
  const a = Deno.env.get("UPSTOX_ANALYTICS_TOKEN")?.trim();
  if (a) {
    try {
      const r = await fetch(`https://api.upstox.com/v2/expired-instruments/expiries?instrument_key=${encodeURIComponent("NSE_INDEX|Nifty 50")}`,
        { headers: { Accept: "application/json", Authorization: `Bearer ${a}` } });
      await r.body?.cancel();
      if (r.status !== 401 && r.status !== 403) return a;
    } catch { /* network hiccup: fall back */ }
  }
  const { data } = await db.rpc("srv_get_token");
  return (data as string | null) ?? null;
}
