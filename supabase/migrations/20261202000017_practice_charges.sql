-- Practice Desk (owner, 2 Dec 2026): real Upstox charges instead of a flat ₹60. buy_charges is booked at entry (null = old flat-₹60 trade);
-- charges = the trade's total charges once it is closed.
alter table public.practice_trades add column if not exists buy_charges double precision, add column if not exists charges double precision;
