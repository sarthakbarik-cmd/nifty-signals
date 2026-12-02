-- Data housekeeping (owner, 2 Dec 2026): weekly cleanup, usage counter, quarterly data-health report + alerts.
--  a) weekly: scheduler run history keeps 7 days; app log keeps 90 days (errors 180 days). Nothing else is deleted automatically.
--  b) quarterly "Data health" Telegram report (first Saturday of Mar / Jun / Sep / Dec) — trader action `health`, run daily.
--  c) alerts: database ≥ 250 MB · month heading past 350,000 function calls · database +20 MB in a week.
--  d) research tables of dropped strategies emptied (kept as empty tables so old research code doesn't break).

-- usage: one row per IST day. trader_calls = every trader request (≈94% of all calls: guard server, guard job, dashboard);
-- cron_calls = scheduled calls to the other functions (paper, sigdesk, api, …), copied from the scheduler history each night.
create table if not exists public.usage_daily (
  date date primary key, trader_calls int not null default 0, cron_calls int not null default 0, db_bytes bigint
);
alter table public.usage_daily enable row level security;
create policy "owner reads" on public.usage_daily for select to authenticated using ((select public.is_owner()));

create or replace function public.srv_usage_bump() returns void language sql security definer set search_path = public as $$
  insert into public.usage_daily (date, trader_calls) values ((now() at time zone 'Asia/Kolkata')::date, 1)
  on conflict (date) do update set trader_calls = usage_daily.trader_calls + 1;
$$;

-- nightly: scheduled calls to functions other than trader (trader counts itself) + database size
create or replace function private.usage_snapshot() returns void language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Kolkata')::date; n int;
begin
  select count(*) into n from cron.job_run_details r join cron.job j on j.jobid = r.jobid
   where (r.start_time at time zone 'Asia/Kolkata')::date = d and j.command ilike '%call_%' and j.command not ilike '%''trader''%';
  insert into public.usage_daily (date, cron_calls, db_bytes) values (d, n, pg_database_size(current_database()))
  on conflict (date) do update set cron_calls = excluded.cron_calls, db_bytes = excluded.db_bytes;
end $$;

-- figures for the report / alerts (service role only)
create or replace function public.srv_data_health() returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'tables', (select jsonb_agg(jsonb_build_object('name', c.relname, 'bytes', pg_total_relation_size(c.oid), 'rows', greatest(c.reltuples, 0)::bigint)
                order by pg_total_relation_size(c.oid) desc)
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where c.relkind = 'r' and n.nspname = 'public'),
    'usage', (select jsonb_agg(to_jsonb(u) order by u.date) from public.usage_daily u where u.date >= (now() at time zone 'Asia/Kolkata')::date - 120),
    'log_days', (select (now()::date - min(ts)::date) from public.logs),
    'cron_rows', (select count(*) from cron.job_run_details));
$$;

-- weekly cleanup
create or replace function private.housekeeping() returns void language plpgsql security definer set search_path = public as $$
begin
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  delete from public.logs where ts < now() - interval '90 days' and level <> 'error';
  delete from public.logs where ts < now() - interval '180 days';
end $$;

do $$ declare f text; begin
  foreach f in array array['srv_usage_bump()', 'srv_data_health()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
revoke all on function private.usage_snapshot() from public, anon, authenticated;
revoke all on function private.housekeeping() from public, anon, authenticated;

-- schedules (UTC): snapshot 23:20 IST daily, health check 23:25 IST daily, cleanup Sunday 03:07 IST
select cron.schedule('usage_snapshot', '50 17 * * *', $$ select private.usage_snapshot() $$);
select cron.schedule('data_health', '55 17 * * *', $$ select private.call_fn('trader', 'health') $$);
select cron.schedule('housekeeping', '37 21 * * 6', $$ select private.housekeeping() $$);

-- d) research data of dropped strategies (BTST, shadow plans, old backtests): results are kept in the code notes
truncate public.option_bt, public.backtest_trades, public.shadow_trades;
