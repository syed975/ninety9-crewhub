-- 0024_price_book_quotes.sql — Quotes: the price book mirror, saved quotes, shoot drafts from quotes.
--
-- All three tables hold CLIENT PRICES, so they follow the money rule:
--   owner everything; partner only while settings.partner_money is on (partner_sees_money());
--   crew and signed-out never.
--
--   * price_book: one row (id = 1), a read-only copy of the brain's Pricing/price-book.json.
--     Written only by .github/workflows/price-book.yml (Management API, runs as postgres) or
--     service_role. Nobody edits prices in the app: the brain is the source of truth.
--   * quotes: quotes saved from the Quotes tab (src/screens/quote.ts). Owner all; partner with
--     money reads and saves (as themselves), can't change or delete.
--   * quote_bookings: "Create shoot draft" from a quote. Pending until Zuhayr confirms or dismisses
--     it. Nothing is written to Notion and nothing is sent to a client from here.
--
-- Also turns on the Quotes tab (module 'quote', off since 0010) once; Zuhayr can switch it off
-- in Settings and a re-run won't turn it back on.
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- price_book (mirror)

create table if not exists public.price_book (
  id         int primary key default 1 check (id = 1),
  book       jsonb not null check (jsonb_typeof(book) = 'object'),
  brain_sha  text,
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists touch_price_book on public.price_book;
create trigger touch_price_book before update on public.price_book
  for each row execute function public.touch_updated_at();
-- No audit trigger: the nightly mirror would copy the whole book into audit_log every night.
-- The brain's git history is the price book's audit trail.

alter table public.price_book enable row level security;
revoke all on public.price_book from anon, authenticated;
grant select on public.price_book to authenticated;
grant select, insert, update, delete on public.price_book to service_role;

drop policy if exists price_book_owner_read on public.price_book;
create policy price_book_owner_read on public.price_book
  for select to authenticated using (public.is_owner());
drop policy if exists price_book_partner_read on public.price_book;
create policy price_book_partner_read on public.price_book
  for select to authenticated using (public.partner_sees_money());

-- ---------------------------------------------------------------- quotes

create table if not exists public.quotes (
  id          uuid primary key default gen_random_uuid(),
  created_by  uuid references public.people (id) on delete set null default public.my_person_id(),
  lead        text,                                  -- who it's for (name or business)
  message     text,                                  -- the lead's message, as pasted
  input       jsonb not null default '{}',           -- the fields the engine used
  options     jsonb not null default '[]',           -- every option, with Zuhayr-only cost/profit
  picked      text,                                  -- name of the option Zuhayr picked
  price       numeric(10, 2) check (price is null or price >= 0),
  client_text text,
  book_sha    text,                                  -- brain commit of the price book used
  book_status text,                                  -- APPROVED / PROPOSED at the time
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists quotes_created_idx on public.quotes (created_at desc);

drop trigger if exists touch_quotes on public.quotes;
create trigger touch_quotes before update on public.quotes
  for each row execute function public.touch_updated_at();

alter table public.quotes enable row level security;
revoke all on public.quotes from anon, authenticated;
grant select, insert, update, delete on public.quotes to authenticated;
grant select, insert, update, delete on public.quotes to service_role;

drop policy if exists quotes_owner_all on public.quotes;
create policy quotes_owner_all on public.quotes
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists quotes_partner_read on public.quotes;
create policy quotes_partner_read on public.quotes
  for select to authenticated using (public.partner_sees_money());
drop policy if exists quotes_partner_insert on public.quotes;
create policy quotes_partner_insert on public.quotes
  for insert to authenticated
  with check (public.partner_sees_money() and created_by = public.my_person_id());

-- ---------------------------------------------------------------- quote_bookings (shoot drafts)

create table if not exists public.quote_bookings (
  id          uuid primary key default gen_random_uuid(),
  quote_id    uuid references public.quotes (id) on delete set null,
  created_by  uuid references public.people (id) on delete set null default public.my_person_id(),
  title       text not null check (length(trim(title)) > 0),
  kind        text,                                  -- Photo / Video / Photo + video / Edit ...
  day         date,
  start_time  text,
  hours       numeric(5, 2) check (hours is null or hours >= 0),
  place       text,
  client      text,
  price       numeric(10, 2) check (price is null or price >= 0),
  notes       text,
  status      text not null default 'pending' check (status in ('pending', 'confirmed', 'dismissed')),
  decided_at  timestamptz,
  decided_by  uuid references public.people (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists quote_bookings_status_idx on public.quote_bookings (status, created_at desc);

drop trigger if exists touch_quote_bookings on public.quote_bookings;
create trigger touch_quote_bookings before update on public.quote_bookings
  for each row execute function public.touch_updated_at();
drop trigger if exists audit_quote_bookings on public.quote_bookings;
create trigger audit_quote_bookings after insert or update or delete on public.quote_bookings
  for each row execute function public.audit_row();

alter table public.quote_bookings enable row level security;
revoke all on public.quote_bookings from anon, authenticated;
grant select, insert, update, delete on public.quote_bookings to authenticated;
grant select, insert, update, delete on public.quote_bookings to service_role;

-- Owner everything (confirm / dismiss). Partner with money: read, and add pending drafts as themselves.
drop policy if exists quote_bookings_owner_all on public.quote_bookings;
create policy quote_bookings_owner_all on public.quote_bookings
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists quote_bookings_partner_read on public.quote_bookings;
create policy quote_bookings_partner_read on public.quote_bookings
  for select to authenticated using (public.partner_sees_money());
drop policy if exists quote_bookings_partner_insert on public.quote_bookings;
create policy quote_bookings_partner_insert on public.quote_bookings
  for insert to authenticated
  with check (public.partner_sees_money() and created_by = public.my_person_id()
              and status = 'pending' and decided_at is null and decided_by is null);

-- ---------------------------------------------------------------- the Quotes tab

-- Row exists since 0010 (off). Turn it on once; config.built marks that it happened, so a
-- re-run never undoes Zuhayr switching it off. The tab still hides for the partner unless
-- partner_money is on (src/modules/index.ts), and RLS above blocks the data either way.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('quote', 'Quotes', true, '{owner,partner}', 210, '{"group":"Work","built":"0024"}')
on conflict (key) do nothing;
update public.modules
   set enabled = true, config = config || '{"built":"0024"}'::jsonb
 where key = 'quote' and not (config ? 'built');
