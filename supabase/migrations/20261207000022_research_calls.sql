-- Research-call tracker (owner, 7 Dec 2026): paper-test the Angel One "F&O - Index Option" research calls.
-- The Oracle listener (owner's Telegram account, read-only) forwards channel messages to `trader` (action research_in).
-- Paper only: nothing here places, changes or cancels an order.

-- Every message the listener forwards, with its edit history (deletions are kept and marked, never removed).
create table public.research_msgs (
  msg_id bigint primary key,                        -- Telegram message id in the channel
  posted_at timestamptz not null,
  text text not null,
  kind text not null,                               -- CALL | BOOK | OTHER
  why text,                                         -- for OTHER: why it was not used
  edits jsonb not null default '[]',                -- [{at, text}] earlier versions, oldest first
  deleted_at timestamptz,
  call_id bigint,
  received_at timestamptz not null default now()
);
create index research_msgs_posted on public.research_msgs (posted_at desc);

-- One row per index-option research call, with the paper replay result.
create table public.research_calls (
  id bigserial primary key,
  msg_id bigint not null unique,
  posted_at timestamptz not null,
  side text not null,
  underlying text not null,
  expiry date not null,
  opt_type text not null,
  strike numeric not null,
  entry_lo numeric not null,
  entry_hi numeric not null,
  target numeric not null,
  sl numeric not null,
  est_pct numeric,
  instrument_key text,                              -- Upstox key (null = contract not found → REVIEW)
  symbol text,
  lot_size int,
  book_msg_id bigint,                               -- "Book Profit" message linked to this call
  book_at timestamptz,
  book_price numeric,                               -- the channel's "Closed at" price (ours is measured)
  book_pct numeric,
  status text not null default 'WAITING',           -- WAITING | NOT_FILLED | OPEN | CLOSED | REVIEW
  note text,
  sim jsonb,                                        -- {entry, fill, a, b, c, mfe_pct, mae_pct} from research.ts
  entry_alerted boolean not null default false,
  edited boolean not null default false,
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);
create index research_calls_status on public.research_calls (status);
create index research_calls_posted on public.research_calls (posted_at desc);

alter table public.research_msgs enable row level security;
alter table public.research_calls enable row level security;
create policy "owner reads" on public.research_msgs for select to authenticated using ((select public.is_owner()));
create policy "owner reads" on public.research_calls for select to authenticated using ((select public.is_owner()));

-- The listener proves it is the paired Oracle server with the same id + secret, but WITHOUT touching last_seen,
-- so a running listener can never hide a stopped guard executor.
create or replace function public.srv_exec_check(p_id uuid, p_secret text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.executors
                  where id = p_id and paired and secret_sha = encode(extensions.digest(p_secret, 'sha256'), 'hex'));
$$;
revoke all on function public.srv_exec_check(uuid, text) from public, anon, authenticated;
grant execute on function public.srv_exec_check(uuid, text) to service_role;
