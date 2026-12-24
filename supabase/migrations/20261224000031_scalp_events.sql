-- Scalp research, part 2 (owner 24 Dec 2026). One row per (minute, option) "event" built from scalp_opt / scalp_ix,
-- with the inputs known at that minute's close and the result of a quick 1-lot trade taken from it. Research only.
-- Rules fixed BEFORE looking at results:
--  · Universe: Nifty weekly options, current expiry (expiry day included), CE and PE, k = −3…+3 strikes from ATM
--    (k > 0 = out of the money, k < 0 = in the money). Decision minutes 09:20–15:00 (m 5…345).
--  · Trade: buy 1 lot, target +T and stop −T points from the fill (T = 10, 15, 20; plus T 20 / stop 10).
--    If target and stop fall in the same minute it counts as the stop. No hit within 15 minutes → exit at that close.
--  · "fast": fill at the next minute's open, no slippage.  "real" (the pass bar): fill one minute later (1-minute delay)
--    + 1 point, and every exit 1 point worse (2 points per round trip). Charges ₹80 per lot round trip, lot 65.
--  · Inputs: delta and gamma from Black-Scholes with India VIX as volatility (r = 0), VIX change over 5/15 min,
--    option OI change over 5/15 min (%), option price change over 5 min, Nifty move over 5 min towards the option.
--  · A signal passes only if "real" P&L per trade is above ₹0 in BOTH halves (Oct–mid Nov, mid Nov–Dec), on ≥ 200 events.
create table public.scalp_ev (
  day date not null, m smallint not null, strike int not null, typ text not null,
  k smallint, dte smallint, spot real, prem real, delta real, gamma real,
  vix real, dvix5 real, dvix15 real, doi5 real, doi15 real, dprem5 real, dspot5 real,
  f10 real, f15 real, f20 real,              -- "fast" result in points, target = stop = T
  r10 real, r15 real, r20 real, r20s10 real, -- "real" result in points (delay + slippage included)
  primary key (day, m, strike, typ)
);
alter table public.scalp_ev enable row level security;

-- Result in points of buying at `fill` with target +t / stop −s, scanning minutes i = s0 … s0+14 of the arrays.
create or replace function public.scalp_exit(hs real[], ls real[], cs real[], s0 int, fill double precision, t double precision, s double precision)
returns double precision language plpgsql immutable set search_path = '' as $$
declare i int;
begin
  if fill is null then return null; end if;
  for i in s0 .. s0 + 14 loop
    if hs[i] is null then return null; end if;
    if ls[i] <= fill - s then return -s; end if;
    if hs[i] >= fill + t then return t; end if;
  end loop;
  return cs[s0 + 14] - fill;
end $$;

create or replace function public.scalp_ncdf(x double precision) returns double precision language sql immutable set search_path = '' as $$
  -- Abramowitz–Stegun 26.2.17
  select case when x >= 0 then 1 - z else z end from (
    select exp(-ax * ax / 2) / sqrt(2 * pi()) * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))) z
    from (select abs(x) ax, 1 / (1 + 0.2316419 * abs(x)) t) a) b
$$;

-- Build events for days [p_from, p_to].
create or replace function public.scalp_build(p_from date, p_to date) returns int language plpgsql set search_path = '' as $$
declare n int;
begin
  delete from public.scalp_ev where day between p_from and p_to;
  insert into public.scalp_ev
  with ix as (
    select day, m, n_c spot, vix, vix - lag(vix, 5) over w dvix5, vix - lag(vix, 15) over w dvix15, n_c - lag(n_c, 5) over w dsp5
    from public.scalp_ix where day between p_from and p_to window w as (partition by day order by m)
  ), b as (
    select o.day, o.m, o.strike, o.typ, o.expiry, o.c, ix.spot, ix.vix, ix.dvix5, ix.dvix15, ix.dsp5,
      lead(o.o, 1) over w o1, lead(o.o, 2) over w o2,
      lag(o.oi, 5) over w oi5, lag(o.oi, 15) over w oi15, o.oi, lag(o.c, 5) over w c5,
      array_agg(o.h) over (w rows between 1 following and 16 following) hs,
      array_agg(o.l) over (w rows between 1 following and 16 following) ls,
      array_agg(o.c) over (w rows between 1 following and 16 following) cs
    from public.scalp_opt o join ix using (day, m)
    where o.day between p_from and p_to
    window w as (partition by o.day, o.strike, o.typ order by o.m)
  ), e as (
    select b.*, (case when typ = 'CE' then strike - round(spot / 50) * 50 else round(spot / 50) * 50 - strike end) / 50 k,
      greatest(((expiry - day) * 1440 + (930 - (555 + m)))::double precision / 525600, 1e-6) tt
    from b where m between 5 and 345
  ), g as (
    select e.*, (ln(spot / strike) + vix / 100 * vix / 100 / 2 * tt) / (vix / 100 * sqrt(tt)) d1 from e where k between -3 and 3 and vix > 0
  )
  select day, m, strike, typ, k, expiry - day, spot, c,
    case when typ = 'CE' then public.scalp_ncdf(d1) else 1 - public.scalp_ncdf(d1) end,
    exp(-d1 * d1 / 2) / sqrt(2 * pi()) / (spot * vix / 100 * sqrt(tt)),
    vix, dvix5, dvix15,
    case when oi5 > 0 then 100.0 * (oi - oi5) / oi5 end, case when oi15 > 0 then 100.0 * (oi - oi15) / oi15 end,
    c - c5, case when typ = 'CE' then dsp5 else -dsp5 end,
    public.scalp_exit(hs, ls, cs, 1, o1, 10, 10), public.scalp_exit(hs, ls, cs, 1, o1, 15, 15), public.scalp_exit(hs, ls, cs, 1, o1, 20, 20),
    public.scalp_exit(hs, ls, cs, 2, o2 + 1, 10, 10) - 1, public.scalp_exit(hs, ls, cs, 2, o2 + 1, 15, 15) - 1,
    public.scalp_exit(hs, ls, cs, 2, o2 + 1, 20, 20) - 1, public.scalp_exit(hs, ls, cs, 2, o2 + 1, 20, 10) - 1
  from g;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.scalp_build(date, date) from public, anon, authenticated;
