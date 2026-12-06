-- Coach (owner 6 Dec 2026): save the 1-min candles of every F&O instrument traded in the real account, at the 15:40 journal,
-- so phase 2 can measure how far each trade went for / against the owner before the exit (MFE / MAE).
-- Weekly options expire every Tuesday and their intraday candles may not be served afterwards, so capture starts now.
create table public.trade_candles (
  date date not null,
  instrument_token text not null,
  symbol text,
  count int not null default 0,
  candles jsonb not null,                           -- [{t,o,h,l,c,v,oi}] oldest first, the whole session
  fetched_at timestamptz not null default now(),
  primary key (date, instrument_token)
);
alter table public.trade_candles enable row level security;
create policy "owner reads" on public.trade_candles for select to authenticated using ((select public.is_owner()));
