-- DD Nifty 4-indicator setup on paper (owner 26 Dec 2026), same columns as paper_breakout. One row per trading day, also without a trade.
-- Written by the `paper` function (action dd) at 15:37 IST, again at 15:45 if the first run failed. Paper only. Rules: functions/_shared/ddlive.ts.
create table public.paper_dd (like public.paper_breakout including all); -- status: NO_TRADE | NO_PRICE | FLIP | TIME
alter table public.paper_dd enable row level security;
revoke all on public.paper_dd from anon, authenticated;
grant select on public.paper_dd to authenticated;
grant all on public.paper_dd to service_role;
create policy "owner reads" on public.paper_dd for select to authenticated using ((select public.is_owner()));

select cron.schedule('paper_dd', '7,15 10 * * 1-5', $$ select private.call_fn('paper', 'dd') $$);
