-- Owner 16 Dec 2026 (fewer messages): the 08:45 pre-market report is now part of the 09:09 morning brief (api action "preopen").
select cron.unschedule('premarket_report');
