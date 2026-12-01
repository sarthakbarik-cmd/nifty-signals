-- Signal Desk (step 3, owner 1 Dec 2026): live Nifty 15-min alerts (PDH/PDL breakouts + candle at a key level),
-- only WITH the 09:20 morning bias, signal candles closing 10:00–13:45, max 5 Telegram alerts a day. Paper-tracked after the close.
create table public.signal_alerts (
  id bigint generated always as identity primary key,
  date date not null, time text not null, setup text not null, kind text not null, dir text not null,
  close double precision not null, level text, level_price double precision, invalid double precision,
  morning text, practice_only boolean not null default false, sent boolean not null default false,
  strike double precision, option_key text, option_type text, option_ltp double precision, lot_size int,
  status text not null default 'OPEN', pts double precision, exit_time text,
  opt_entry double precision, opt_exit double precision, opt_pnl double precision,
  created_at timestamptz not null default now(),
  unique (date, time, setup, dir)
);
create index signal_alerts_date on public.signal_alerts (date desc);
alter table public.signal_alerts enable row level security;
create policy "owner reads" on public.signal_alerts for select to authenticated using ((select public.is_owner()));

-- scan 1 minute after each 15-min close, 09:31–14:46 IST (the function keeps 10:00–13:45 closes); tracking at 15:33 IST
select cron.schedule('sigdesk_scan', '1,16,31,46 4-9 * * 1-5', $$ select private.call_fn('sigdesk', 'scan') $$);
select cron.schedule('sigdesk_eod', '3 10 * * 1-5', $$ select private.call_fn('sigdesk', 'eod') $$);

-- shadow plans D and E retired (owner, 1 Dec 2026): stop the evening paper job (its message is now in the 15:40 day report)
select cron.unschedule('paper_eod');
update public.app_config set value = value || '{"shadow_variants": []}'::jsonb, updated_at = now() where key = 'settings';
