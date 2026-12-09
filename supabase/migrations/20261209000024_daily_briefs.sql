-- Daily Nifty briefs (owner 9 Dec 2026). Messages only — no rule changes; the 09:20 bias still decides signals.
--   08:30 Upstox approval request (was 08:45) · 08:45 pre-market report · 09:05 reminder if not approved
--   09:09 pre-open update · 16:00 post-market report (the 15:45 job now alerts only on problems).
create table public.market_eod (
  date date primary key,
  nifty jsonb,        -- {o,h,l,c,chg}
  vix jsonb,          -- {last,chg,pct}
  sectors jsonb,      -- [{name,pct}]
  expected jsonb,     -- 08:45: {bias, implied, gift}
  score jsonb,        -- 16:00 scorecard inputs
  updated_at timestamptz not null default now()
);
alter table public.market_eod enable row level security;
create policy "owner reads" on public.market_eod for select to authenticated using ((select public.is_owner()));

-- pg_cron runs in UTC (IST − 5:30)
select cron.alter_job((select jobid from cron.job where jobname = 'request_token'), schedule := '0 3 * * 1-5');   -- 08:30 IST
select cron.schedule('premarket_report', '15 3 * * 1-5', $$ select private.call_api('premarket_report') $$);      -- 08:45 IST
select cron.schedule('token_reminder',   '35 3 * * 1-5', $$ select private.call_api('token_reminder') $$);        -- 09:05 IST
select cron.schedule('preopen',          '39 3 * * 1-5', $$ select private.call_api('preopen') $$);               -- 09:09 IST
select cron.schedule('post_market',      '30 10 * * 1-5', $$ select private.call_api('post_market') $$);          -- 16:00 IST
