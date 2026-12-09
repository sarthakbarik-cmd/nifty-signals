-- Silent GIFT Nifty test (owner 9 Dec 2026): read NSE IX's public "derivatives watch" at 08:30, 08:45 and 09:09 IST on
-- weekdays and log the near-month NIFTY future (price, change, exchange timestamp). No messages, no live effect.
-- Stops itself after 16 Dec 2026.
create or replace function private.gift_probe() returns void language plpgsql security definer set search_path = '' as $$
declare rid bigint;
begin
  select net.http_get(url := 'https://www.nseix.com/api/derivatives-watch?inst_type1=IDX&inst_type2=STK&type=live',
    headers := '{"User-Agent":"Mozilla/5.0","Referer":"https://www.nseix.com/","Accept":"application/json"}'::jsonb,
    timeout_milliseconds := 20000) into rid;
  insert into public.logs (job, level, message, data) values ('gift_probe_req', 'info', 'request sent', jsonb_build_object('rid', rid));
end $$;

create or replace function private.gift_record() returns void language plpgsql security definer set search_path = '' as $$
declare rid bigint; r record; fut jsonb;
begin
  if current_date > date '2026-12-16' then
    perform cron.unschedule(jobname) from cron.job where jobname like 'gift_probe%' or jobname like 'gift_record%';
    return;
  end if;
  select (data->>'rid')::bigint into rid from public.logs where job = 'gift_probe_req' order by ts desc limit 1;
  select status_code, content, error_msg, timed_out into r from net._http_response where id = rid;
  if not found then
    insert into public.logs (job, level, message, data) values ('gift_probe', 'warn', 'no response yet', jsonb_build_object('rid', rid));
    return;
  end if;
  if r.status_code = 200 then
    select x into fut from jsonb_array_elements((r.content::jsonb)->'data') x
      where x->>'SYMBOL' = 'NIFTY' and x->>'INSTRUMENTTYPE' = 'FUTIDX'
      order by to_date(x->>'EXPIRYDATE', 'DD-Mon-YYYY') limit 1;
  end if;
  insert into public.logs (job, level, message, data) values ('gift_probe', case when fut is null then 'warn' else 'info' end,
    case when fut is null then 'GIFT Nifty not read' else 'GIFT Nifty ' || (fut->>'LASTPRICE') || ' (' || (fut->>'CHANGE') || ', ' || (fut->>'PERCHANGE') || '%) at ' || (fut->>'TIMESTMP') end,
    jsonb_build_object('status', r.status_code, 'error', r.error_msg, 'timed_out', r.timed_out,
      'ltp', fut->'LASTPRICE', 'chg', fut->'CHANGE', 'pct', fut->'PERCHANGE', 'prev_close', fut->'CLOSE', 'ts', fut->'TIMESTMP', 'expiry', fut->'EXPIRYDATE'));
end $$;

-- pg_cron runs in UTC: 08:30 / 08:45 / 09:09 IST = 03:00 / 03:15 / 03:39 UTC; record one minute later.
select cron.schedule('gift_probe_0830', '0 3 * * 1-5', $$ select private.gift_probe() $$);
select cron.schedule('gift_record_0830', '1 3 * * 1-5', $$ select private.gift_record() $$);
select cron.schedule('gift_probe_0845', '15 3 * * 1-5', $$ select private.gift_probe() $$);
select cron.schedule('gift_record_0845', '16 3 * * 1-5', $$ select private.gift_record() $$);
select cron.schedule('gift_probe_0909', '39 3 * * 1-5', $$ select private.gift_probe() $$);
select cron.schedule('gift_record_0909', '40 3 * * 1-5', $$ select private.gift_record() $$);
