-- Scalp research (owner 24 Dec 2026): can OI, VIX and Greeks pick the Nifty option strike most likely to move 10–20 points?
-- Raw 1-minute data copied once from Upstox (expired Nifty weekly options, current expiry, ATM ±3 strikes; Nifty 50 and
-- India VIX). Research only: no orders, no alerts, no live effect. Filled by the `scalpbt` function; analysis is in SQL.
-- m = minutes since 09:15 IST (0 … 374).
create table public.scalp_opt (
  day date not null,
  expiry date not null,
  strike int not null,
  typ text not null check (typ in ('CE', 'PE')),
  m smallint not null,
  o real, h real, l real, c real,
  vol int,
  oi int,
  primary key (day, strike, typ, m)
);
create table public.scalp_ix (
  day date not null,
  m smallint not null,
  n_o real, n_h real, n_l real, n_c real,   -- Nifty 50
  vix real,                                -- India VIX close
  primary key (day, m)
);
alter table public.scalp_opt enable row level security;
alter table public.scalp_ix enable row level security;
