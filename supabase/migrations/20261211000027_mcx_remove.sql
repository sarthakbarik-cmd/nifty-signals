-- Owner 11 Dec 2026: MCX is out of the app completely (no lock, no tracking). Removes the 23:58 job and the commodity table.
select cron.unschedule('mcx_journal');
drop table if exists public.mcx_trades;
