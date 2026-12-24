-- Scalp research finished (owner 24 Dec 2026): no OI / VIX / Greeks signal passed, so the raw data is deleted.
-- Migrations 30–31 and functions/scalpbt stay for history; the loader cannot run without these tables.
drop function if exists public.scalp_build(date, date);
drop function if exists public.scalp_exit(real[], real[], real[], int, double precision, double precision, double precision);
drop function if exists public.scalp_ncdf(double precision);
drop table if exists public.scalp_ev;
drop table if exists public.scalp_opt;
drop table if exists public.scalp_ix;
