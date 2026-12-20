-- Coach phase 2 (owner approved 6 Dec 2026, built 20 Dec 2026): best / worst open P&L per real trade and coach flags.
alter table public.real_trades add column if not exists mfe_rs double precision;  -- best open P&L while held (₹, gross)
alter table public.real_trades add column if not exists mae_rs double precision;  -- worst open P&L while held (₹, gross)
alter table public.real_trades add column if not exists flags text[];             -- QUICK_AFTER_LOSS / BIGGER_SIZE / CUT_WINNER / GREEN_TO_RED
