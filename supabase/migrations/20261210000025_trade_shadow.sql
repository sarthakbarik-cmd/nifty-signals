-- Shadow plans for the owner's real trades (owner 10 Dec 2026): after the 15:50 journal, each real trade is replayed per 1 lot
-- with plans A (−15 / +30), B (−15 / +20), C (−20 / no target), exit at 12:00 (entries before noon) or the close.
-- Results only, shown in Reports → Shadow. No orders, no alerts, no live effect. Rules: functions/_shared/tradeshadow.ts.
create table public.trade_shadow (
  date date not null,
  seq int not null,
  symbol text,
  instrument_token text,
  entry_time text,
  entry numeric,
  lots numeric,
  status text not null,          -- OK | SKIPPED
  reason text,
  you jsonb,                     -- {exit, at, pts, rs} per 1 lot, after charges
  plans jsonb,                   -- {A:{exit,at,why,pts,rs}, B:…, C:…}
  computed_at timestamptz not null default now(),
  primary key (date, seq)
);
alter table public.trade_shadow enable row level security;
create policy "owner reads" on public.trade_shadow for select to authenticated using ((select public.is_owner()));
