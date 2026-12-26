-- Range breakout on paper beside Trend Rider (owner 26 Dec 2026). One row per trading day, also when there was no trade.
-- Written by the `paper` function (action breakout) at 15:36 IST, again at 15:44 if the first run failed; the 15:50 day report reads it.
-- Paper only: no orders, no messages. Rules: functions/_shared/brklive.ts.
create table public.paper_breakout (
  date date primary key,
  status text not null,            -- NO_TRADE | NO_PRICE | TARGET | SL | TRAIL | CAP | EMERGENCY | TIME
  reason text,
  side text, b_time text, entry_time text, exit_time text,
  strike int, expiry date, option_key text,
  nifty_entry numeric, nifty_sl numeric, nifty_target numeric, r numeric,
  entry_premium numeric, exit_premium numeric, pnl_rs numeric,
  details jsonb,
  computed_at timestamptz not null default now()
);
alter table public.paper_breakout enable row level security;
revoke all on public.paper_breakout from anon, authenticated;
grant select on public.paper_breakout to authenticated;
grant all on public.paper_breakout to service_role;
create policy "owner reads" on public.paper_breakout for select to authenticated using ((select public.is_owner()));

select cron.schedule('paper_breakout', '6,14 10 * * 1-5', $$ select private.call_fn('paper', 'breakout') $$);
