-- Real-account trade journal (Upstox) — written every trading day at 15:40 IST by `trader` action `journal`.
-- Feeds discipline step 1b (good-day cap, monthly target / give-back locks) and the daily / monthly reports.
create table public.real_days (
  date date primary key,
  pnl double precision not null,          -- gross day P&L from Upstox positions (before charges)
  fo_pnl double precision,                -- F&O part
  peak double precision,                  -- best P&L during the day
  trades int,                             -- positions opened from flat
  cap double precision,                   -- that day's loss cap
  lock_reason text,                       -- LOSS / FLOOR / MAX_TRADES / MONTH_TARGET / GIVEBACK (null = not locked)
  alerts text[],
  created_at timestamptz not null default now()
);
create table public.real_trades (
  id bigint generated always as identity primary key,
  date date not null, seq int not null, instrument_token text not null, symbol text, side text, qty int,
  entry_at text, exit_at text, entry_price double precision, exit_price double precision, pnl double precision, status text,
  created_at timestamptz not null default now()
);
create index real_trades_date on public.real_trades (date desc);
alter table public.real_days enable row level security;
alter table public.real_trades enable row level security;
create policy "owner reads" on public.real_days for select to authenticated using ((select public.is_owner()));
create policy "owner reads" on public.real_trades for select to authenticated using ((select public.is_owner()));

-- Step 1b defaults (owner: "use defaults", 1 Dec 2026)
update public.app_config set value = value || jsonb_build_object('guard_good_day', 1500, 'guard_good_pct', 0.5, 'guard_cap_min', 500,
  'guard_capital', 50000, 'guard_mfloor_pct', 0.7), updated_at = now() -- monthly target 30% / floor start 14% / floor min 10% of capital
where key = 'settings';

-- 15:40 IST (10:10 UTC) on weekdays; the function skips holidays.
select cron.schedule('journal', '10 10 * * 1-5', $$ select private.call_fn('trader', 'journal') $$);
