-- NSE timing change from 7 Dec 2026: F&O non-expiring contracts trade until 15:45
-- (closing auction 15:30–15:40). Move the trade journal + day report from 15:40 to
-- 15:50 IST so the order book, trades and candles are complete when they are saved.
select cron.alter_job((select jobid from cron.job where jobname = 'journal'), schedule := '20 10 * * 1-5');
