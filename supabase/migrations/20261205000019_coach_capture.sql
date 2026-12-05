-- Trading coach, phase 1 (owner, 5 Dec 2026): capture the data the behaviour coach will need. Nothing is analysed yet.
--  a) Practice Desk entry tag: why (SIGNAL / LEVEL / VIEW) and confidence 1–3, plus the underlying's spot at entry (for level analysis).
--  b) Practice Desk change log: every manual SL / target / trail change (old → new), so "widened the stop" can be seen.
--  c) Real account: the day's Upstox order book (read-only), incl. the history of stop-loss orders (placed / modified / cancelled).
alter table public.practice_trades
  add column if not exists tag_reason text check (tag_reason in ('SIGNAL', 'LEVEL', 'VIEW')),
  add column if not exists tag_conf smallint check (tag_conf between 1 and 3),
  add column if not exists spot_at_entry double precision;

create table public.practice_events (
  id bigint generated always as identity primary key,
  trade_id bigint not null references public.practice_trades (id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null check (kind in ('MODIFY')),
  ltp double precision,
  old jsonb not null, new jsonb not null           -- {sl_price, target_price, trail}
);
create index practice_events_trade on public.practice_events (trade_id);
alter table public.practice_events enable row level security;
create policy "owner reads" on public.practice_events for select to authenticated using ((select public.is_owner()));

create table public.real_orders (
  date date not null,
  order_id text not null,
  placed_at text, symbol text, instrument_token text, txn text, order_type text, product text,
  qty int, filled_qty int, price double precision, trigger_price double precision, avg_price double precision,
  status text, status_message text, tag text,
  history jsonb,                                    -- order history (only for SL / SL-M orders): every modification
  primary key (date, order_id)
);
alter table public.real_orders enable row level security;
create policy "owner reads" on public.real_orders for select to authenticated using ((select public.is_owner()));
