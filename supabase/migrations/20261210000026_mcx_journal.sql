-- Commodity (MCX) journal (owner 10 Dec 2026, option C): MCX trades are tracked separately from the NSE/BSE journal,
-- so the guard's money rules (daily cap, good-day cap, month target) stay exactly as they are. Gross P&L, before charges.
create table public.mcx_trades (
  date date not null,
  seq int not null,
  instrument_token text,            -- null for trades backfilled from Upstox trade history
  symbol text,
  side text,
  lots double precision,
  qty double precision,             -- units (barrels / mmBtu)
  entry_at text,
  exit_at text,
  entry_price double precision,
  exit_price double precision,
  pnl double precision,
  status text,
  note text,
  created_at timestamptz not null default now(),
  primary key (date, seq)
);
alter table public.mcx_trades enable row level security;
create policy "owner reads" on public.mcx_trades for select to authenticated using ((select public.is_owner()));

-- 23:58 IST Mon–Fri (after MCX closes): today's MCX fills, read-only
select cron.schedule('mcx_journal', '28 18 * * 1-5', $$ select private.call_fn('trader', 'mcx_journal') $$);
