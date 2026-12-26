create extension if not exists pgcrypto;

-- Sequential bill number source.
create sequence if not exists public.invoice_id_seq start with 1;

create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null
);

-- A constant expression is unique for every row, limiting this allowlist to one admin.
create unique index if not exists admin_users_single_admin_idx
  on public.admin_users ((true));

alter table public.admin_users enable row level security;

-- Central role check used by RLS policies and privileged RPCs.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.admin_users au
    where au.user_id = auth.uid()
  );
$$;

create table if not exists public.sarees (
  id text primary key,
  name text not null,
  fabric text not null,
  color_design text,
  price numeric(10,2) not null check (price >= 0),
  image_url text,
  status text not null default 'available' check (status in ('available','reserved','sold','damaged')),
  is_published boolean not null default false,
  sold_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.sarees alter column id drop default;

create index if not exists sarees_status_idx on public.sarees(status);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('saree-images', 'saree-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid unique not null,
  invoice_number text unique not null default ('BP-' || lpad(nextval('public.invoice_id_seq')::text, 4, '0')),
  public_token uuid unique not null default gen_random_uuid(),
  customer_name text,
  customer_phone text check (customer_phone is null or customer_phone ~ '^[0-9]{10}$'),
  payment_method text not null default 'UPI' check (payment_method in ('UPI','Cash','Card','Exchange')),
  subtotal numeric(10,2) not null check (subtotal >= 0),
  discount numeric(10,2) not null check (discount >= 0),
  total numeric(10,2) not null check (total >= 0),
  previous_bills_paid numeric(10,2) not null default 0 check (previous_bills_paid >= 0),
  amount_received_at_sale numeric(10,2) not null default 0 check (amount_received_at_sale >= 0),
  payment_ledger_initialized boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.invoices
  add column if not exists payment_ledger_initialized boolean not null default false;
alter table public.invoices
  add column if not exists previous_bills_paid numeric(10,2) not null default 0 check (previous_bills_paid >= 0);
alter table public.invoices
  add column if not exists amount_received_at_sale numeric(10,2) not null default 0 check (amount_received_at_sale >= 0);

create table if not exists public.invoice_payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  amount numeric(10,2) not null check (amount > 0),
  payment_method text not null check (payment_method in ('UPI','Cash','Card','Exchange')),
  paid_at timestamptz not null default now()
);

create index if not exists invoice_payments_invoice_id_idx
  on public.invoice_payments(invoice_id);

create table if not exists public.invoice_payment_edits (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  payment_id uuid not null,
  previous_amount numeric(10,2) not null check (previous_amount > 0),
  new_amount numeric(10,2) not null check (new_amount > 0),
  previous_method text not null check (previous_method in ('UPI','Cash','Card','Exchange')),
  new_method text not null check (new_method in ('UPI','Cash','Card','Exchange')),
  edited_by uuid references auth.users(id) on delete set null,
  edited_at timestamptz not null default now()
);

create index if not exists invoice_payment_edits_invoice_id_idx
  on public.invoice_payment_edits(invoice_id);

create table if not exists public.google_sheet_settings (
  key text primary key check (key = 'primary'),
  spreadsheet_id text not null unique,
  updated_at timestamptz not null default now()
);

-- Existing invoices were treated as fully paid before payment tracking was added.
insert into public.invoice_payments (invoice_id, amount, payment_method, paid_at)
select i.id, i.total, i.payment_method, i.created_at
from public.invoices i
where i.total > 0
  and not i.payment_ledger_initialized
  and not exists (
    select 1
    from public.invoice_payments p
    where p.invoice_id = i.id
  );

update public.invoices
set payment_ledger_initialized = true
where not payment_ledger_initialized;

alter table public.invoices
  alter column payment_ledger_initialized set default true;

create index if not exists invoices_customer_phone_idx on public.invoices(customer_phone);

create table if not exists public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  saree_id text not null references public.sarees(id),
  price numeric(10,2) not null check (price >= 0),
  status text not null default 'sold' check (status in ('sold','returned')),
  unique (invoice_id, saree_id)
);

create table if not exists public.returns (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id),
  saree_id text not null references public.sarees(id),
  refund_amount numeric(10,2) not null check (refund_amount >= 0),
  refund_method text not null default 'UPI' check (refund_method in ('UPI','Cash','Exchange Credit')),
  reason text,
  returned_at timestamptz not null default now()
);

create table if not exists public.exchanges (
  id uuid primary key default gen_random_uuid(),
  old_invoice_id uuid not null references public.invoices(id),
  new_invoice_id uuid not null unique references public.invoices(id),
  old_saree_id text not null references public.sarees(id),
  trade_in_value numeric(10,2) not null check (trade_in_value >= 0),
  credit_applied numeric(10,2) not null check (credit_applied >= 0),
  refund_amount numeric(10,2) not null check (refund_amount >= 0),
  refund_method text not null check (refund_method in ('UPI','Cash')),
  created_at timestamptz not null default now(),
  unique (old_invoice_id, old_saree_id)
);

create table if not exists public.invoice_exchanges (
  id uuid primary key default gen_random_uuid(),
  idempotency_key uuid not null unique,
  invoice_id uuid not null references public.invoices(id),
  old_saree_id text not null references public.sarees(id),
  new_saree_ids text[] not null,
  old_item_price numeric(10,2) not null check (old_item_price >= 0),
  total_before numeric(10,2) not null check (total_before >= 0),
  total_after numeric(10,2) not null check (total_after >= 0),
  refund_amount numeric(10,2) not null default 0 check (refund_amount >= 0),
  refund_method text not null check (refund_method in ('UPI','Cash')),
  created_at timestamptz not null default now(),
  unique (invoice_id, old_saree_id)
);

alter table public.returns
  add column if not exists credit_amount numeric(10,2) not null default 0 check (credit_amount >= 0);

-- Row-level policies are the database boundary; UI checks are not authorization.
alter table public.sarees enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.invoice_payments enable row level security;
alter table public.returns enable row level security;
alter table public.exchanges enable row level security;
alter table public.invoice_exchanges enable row level security;
alter table public.invoice_payment_edits enable row level security;
alter table public.google_sheet_settings enable row level security;

drop policy if exists "admins all admin_users" on public.admin_users;
create policy "admins all admin_users" on public.admin_users
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all sarees" on public.sarees;
create policy "admins all sarees" on public.sarees
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "public published available sarees" on public.sarees;
create policy "public published available sarees" on public.sarees
  for select to anon using (status = 'available' and is_published = true);

drop policy if exists "public read saree images" on storage.objects;
create policy "public read saree images" on storage.objects
  for select to anon, authenticated using (bucket_id = 'saree-images');

drop policy if exists "admins upload saree images" on storage.objects;
create policy "admins upload saree images" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'saree-images' and public.is_admin());

drop policy if exists "admins update saree images" on storage.objects;
create policy "admins update saree images" on storage.objects
  for update to authenticated
  using (bucket_id = 'saree-images' and public.is_admin())
  with check (bucket_id = 'saree-images' and public.is_admin());

drop policy if exists "admins delete saree images" on storage.objects;
create policy "admins delete saree images" on storage.objects
  for delete to authenticated
  using (bucket_id = 'saree-images' and public.is_admin());

drop policy if exists "admins all invoices" on public.invoices;
create policy "admins all invoices" on public.invoices
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all invoice_items" on public.invoice_items;
create policy "admins all invoice_items" on public.invoice_items
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all invoice_payments" on public.invoice_payments;
create policy "admins all invoice_payments" on public.invoice_payments
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all returns" on public.returns;
create policy "admins all returns" on public.returns
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all exchanges" on public.exchanges;
create policy "admins all exchanges" on public.exchanges
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all invoice_exchanges" on public.invoice_exchanges;
create policy "admins all invoice_exchanges" on public.invoice_exchanges
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins select invoice_payment_edits" on public.invoice_payment_edits;
create policy "admins select invoice_payment_edits" on public.invoice_payment_edits
  for select to authenticated using (public.is_admin());

drop policy if exists "admins manage google_sheet_settings" on public.google_sheet_settings;
create policy "admins manage google_sheet_settings" on public.google_sheet_settings
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Table grants enable API operations; RLS still limits authenticated access to admins.
grant usage on schema public to anon, authenticated;
grant select on public.sarees to anon;
grant select, insert, update, delete on public.sarees to authenticated;
grant select, insert, update, delete on public.admin_users to authenticated;
grant select, insert, update, delete on public.invoices to authenticated;
grant select, insert, update, delete on public.invoice_items to authenticated;
grant select, insert, update, delete on public.invoice_payments to authenticated;
grant select, insert, update, delete on public.returns to authenticated;
grant select, insert, update, delete on public.exchanges to authenticated;
grant select, insert, update, delete on public.invoice_exchanges to authenticated;
grant select on public.invoice_payment_edits to authenticated;
grant select, insert, update on public.google_sheet_settings to authenticated;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Atomically locks available sarees, records an invoice, and marks them sold.
-- Repeating the same idempotency key returns its original invoice result.
create or replace function public.complete_sale(
  p_idempotency_key uuid,
  p_saree_ids text[],
  p_customer_name text,
  p_customer_phone text,
  p_payment_method text,
  p_discount numeric,
  p_amount_paid numeric,
  p_previous_payment_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_ids text[];
  v_subtotal numeric(10,2);
  v_total numeric(10,2);
  v_amount_paid numeric(10,2);
  v_previous_payment numeric(10,2);
  v_previous_total_due numeric(10,2);
  v_previous_balance_after numeric(10,2);
  v_previous_remaining numeric(10,2);
  v_previous_allocation numeric(10,2);
  v_total_paid numeric(10,2);
  v_return_value numeric(10,2);
  v_phone text;
  v_clean_phone text;
  v_count integer;
  v_previous_invoice record;
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end;

  v_phone := regexp_replace(coalesce(p_customer_phone,''), '[^0-9]', '', 'g');
  v_clean_phone := case
    when length(v_phone) >= 10 then right(v_phone, 10)
    else null
  end;
  v_previous_payment := coalesce(p_previous_payment_amount, 0);
  if v_previous_payment < 0 then
    raise exception 'Previous-bill payment must be zero or positive';
  end if;
  if v_previous_payment > 0 and v_clean_phone is null then
    raise exception 'A valid customer phone number is required to pay previous bills';
  end if;

  select * into v_invoice
  from public.invoices i
  where i.idempotency_key = p_idempotency_key;
  if found then
    select coalesce(sum(p.amount), 0)
    into v_total_paid
    from public.invoice_payments p
    where p.invoice_id = v_invoice.id;

    select coalesce(sum(r.credit_amount), 0)
    into v_return_value
    from public.returns r
    where r.invoice_id = v_invoice.id;
    v_return_value := v_return_value
      + coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = v_invoice.id), 0)
      + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = v_invoice.id), 0);

    select coalesce(sum(greatest(
      i.total
      - coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0)
      - coalesce((select sum(r.credit_amount) from public.returns r where r.invoice_id = i.id), 0)
      + coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = i.id), 0)
      + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = i.id), 0),
      0
    )), 0)
    into v_previous_total_due
    from public.invoices i
    where i.customer_phone = v_clean_phone
      and i.id <> v_invoice.id;

    return jsonb_build_object(
      'invoice_number', v_invoice.invoice_number,
      'public_token', v_invoice.public_token,
      'total', v_invoice.total,
      'amount_paid', v_total_paid,
      'balance_due', greatest(v_invoice.total - v_total_paid - v_return_value, 0),
      'previous_amount_paid', v_invoice.previous_bills_paid,
      'previous_bills_paid', v_invoice.previous_bills_paid,
      'amount_received_at_sale', v_invoice.amount_received_at_sale,
      'previous_balance_due', v_previous_total_due
    );
  end if;

  select array_agg(distinct id order by id)
  into v_ids
  from unnest(coalesce(p_saree_ids, array[]::text[])) id;
  v_ids := coalesce(v_ids, array[]::text[]);
  if cardinality(v_ids) = 0 then
    raise exception 'No sarees selected';
  end if;

  if p_discount is null or p_discount < 0 then
    raise exception 'Discount must be zero or positive';
  end if;

  if v_previous_payment > 0 then
    perform i.id
    from public.invoices i
    where i.customer_phone = v_clean_phone
    order by i.created_at, i.id
    for update;
  end if;

  select coalesce(sum(greatest(
    i.total
    - coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0)
    - coalesce((select sum(r.credit_amount) from public.returns r where r.invoice_id = i.id), 0)
    + coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = i.id), 0)
    + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = i.id), 0),
    0
  )), 0)
  into v_previous_total_due
  from public.invoices i
  where i.customer_phone = v_clean_phone;

  if v_previous_payment > v_previous_total_due then
    raise exception 'Previous-bill payment exceeds the outstanding balance of %', v_previous_total_due;
  end if;

  select count(*), coalesce(sum(s.price), 0)
  into v_count, v_subtotal
  from (
    select s.*
    from public.sarees s
    where s.id = any(v_ids)
      and s.status = 'available'
    order by s.id
    for update
  ) s;

  if v_count <> cardinality(v_ids) then
    raise exception 'One or more sarees are unavailable';
  end if;

  v_total := v_subtotal - coalesce(p_discount, 0);
  if v_total < 0 then
    raise exception 'Discount cannot exceed subtotal';
  end if;

  v_amount_paid := coalesce(p_amount_paid, v_total);
  if v_amount_paid < 0 or v_amount_paid > v_total then
    raise exception 'Amount paid must be between zero and the bill total';
  end if;
  if v_amount_paid < v_total and nullif(trim(coalesce(p_customer_name, '')), '') is null then
    raise exception 'Customer name is required for partial or pay-later invoices';
  end if;

  insert into public.invoices (
    idempotency_key, customer_name, customer_phone, payment_method,
    subtotal, discount, total, previous_bills_paid, amount_received_at_sale
  ) values (
    p_idempotency_key, nullif(trim(coalesce(p_customer_name,'')), ''),
    v_clean_phone, p_payment_method, v_subtotal, coalesce(p_discount,0), v_total,
    v_previous_payment, v_previous_payment + v_amount_paid
  )
  returning * into v_invoice;

  if v_amount_paid > 0 then
    insert into public.invoice_payments (invoice_id, amount, payment_method)
    values (v_invoice.id, v_amount_paid, p_payment_method);
  end if;

  insert into public.invoice_items (invoice_id, saree_id, price)
  select v_invoice.id, s.id, s.price
  from public.sarees s
  where s.id = any(v_ids)
  order by s.id;

  update public.sarees s
  set status = 'sold', sold_at = now()
  where s.id = any(v_ids);

  v_previous_remaining := v_previous_payment;
  for v_previous_invoice in
    select
      i.id,
      greatest(
        i.total
        - coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0)
        - coalesce((select sum(r.credit_amount) from public.returns r where r.invoice_id = i.id), 0)
        + coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = i.id), 0)
        + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = i.id), 0),
        0
      ) as balance_due
    from public.invoices i
    where i.customer_phone = v_clean_phone
      and i.id <> v_invoice.id
    order by i.created_at, i.id
  loop
    exit when v_previous_remaining <= 0;
    v_previous_allocation := least(v_previous_invoice.balance_due, v_previous_remaining);
    if v_previous_allocation > 0 then
      insert into public.invoice_payments (invoice_id, amount, payment_method)
      values (v_previous_invoice.id, v_previous_allocation, p_payment_method);
      v_previous_remaining := v_previous_remaining - v_previous_allocation;
    end if;
  end loop;

  if v_previous_remaining > 0 then
    raise exception 'Previous-bill balances changed; refresh the customer balance and retry';
  end if;

  v_previous_balance_after := greatest(v_previous_total_due - v_previous_payment, 0);

  return jsonb_build_object(
    'invoice_number', v_invoice.invoice_number,
    'public_token', v_invoice.public_token,
    'total', v_invoice.total,
    'amount_paid', v_amount_paid,
    'balance_due', v_total - v_amount_paid,
    'previous_amount_paid', v_previous_payment,
    'previous_bills_paid', v_previous_payment,
    'amount_received_at_sale', v_previous_payment + v_amount_paid,
    'previous_balance_due', v_previous_balance_after
  );
end;
$$;

-- Keep the existing RPC shape for clients that do not send prior-bill payments.
create or replace function public.complete_sale(
  p_idempotency_key uuid,
  p_saree_ids text[],
  p_customer_name text,
  p_customer_phone text,
  p_payment_method text,
  p_discount numeric,
  p_amount_paid numeric
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.complete_sale(
    p_idempotency_key,
    p_saree_ids,
    p_customer_name,
    p_customer_phone,
    p_payment_method,
    p_discount,
    p_amount_paid,
    0
  );
$$;

-- Preserve the old fully-paid RPC signature for clients not yet upgraded.
create or replace function public.complete_sale(
  p_idempotency_key uuid,
  p_saree_ids text[],
  p_customer_name text,
  p_customer_phone text,
  p_payment_method text,
  p_discount numeric default 0
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select public.complete_sale(
    p_idempotency_key,
    p_saree_ids,
    p_customer_name,
    p_customer_phone,
    p_payment_method,
    p_discount,
    null,
    0
  );
$$;

revoke execute on function public.complete_sale(uuid, text[], text, text, text, numeric) from public, anon;
revoke execute on function public.complete_sale(uuid, text[], text, text, text, numeric, numeric) from public, anon;
revoke execute on function public.complete_sale(uuid, text[], text, text, text, numeric, numeric, numeric) from public, anon;
grant execute on function public.complete_sale(uuid, text[], text, text, text, numeric) to authenticated;
grant execute on function public.complete_sale(uuid, text[], text, text, text, numeric, numeric) to authenticated;
grant execute on function public.complete_sale(uuid, text[], text, text, text, numeric, numeric, numeric) to authenticated;

drop function if exists public.complete_exchange(uuid, text[], text, text, numeric, text, numeric, text, text);

-- Replaces the item on its original invoice so its unpaid balance follows the new price.
create or replace function public.complete_exchange(
  p_idempotency_key uuid,
  p_old_saree_id text,
  p_replacement_saree_ids text[],
  p_refund_method text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_old_item public.invoice_items%rowtype;
  v_old_saree public.sarees%rowtype;
  v_exchange public.invoice_exchanges%rowtype;
  v_ids text[];
  v_old_total numeric(10,2);
  v_old_subtotal numeric(10,2);
  v_new_items_subtotal numeric(10,2);
  v_new_subtotal numeric(10,2);
  v_new_discount numeric(10,2);
  v_new_total numeric(10,2);
  v_total_paid numeric(10,2);
  v_return_credits numeric(10,2);
  v_previous_exchange_refunds numeric(10,2);
  v_refund_amount numeric(10,2);
  v_balance_due numeric(10,2);
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end if;
  if p_refund_method is null or p_refund_method not in ('UPI','Cash') then
    raise exception 'Choose UPI or Cash for any exchange refund';
  end if;

  select * into v_exchange
  from public.invoice_exchanges ie
  where ie.idempotency_key = p_idempotency_key;
  if found then
    select * into v_invoice
    from public.invoices i
    where i.id = v_exchange.invoice_id;
    if not found then
      raise exception 'Exchange invoice was not found';
    end if;
    select coalesce(sum(p.amount), 0)
    into v_total_paid
    from public.invoice_payments p
    where p.invoice_id = v_invoice.id;
    select greatest(
      v_invoice.total
      - v_total_paid
      - coalesce((select sum(r.credit_amount) from public.returns r where r.invoice_id = v_invoice.id), 0)
      + coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = v_invoice.id), 0)
      + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = v_invoice.id), 0),
      0
    ) into v_balance_due;
    return jsonb_build_object(
      'invoice_number', v_invoice.invoice_number,
      'public_token', v_invoice.public_token,
      'customer_name', v_invoice.customer_name,
      'customer_phone', v_invoice.customer_phone,
      'subtotal', v_invoice.subtotal,
      'discount', v_invoice.discount,
      'total', v_invoice.total,
      'amount_paid', v_total_paid,
      'balance_due', v_balance_due,
      'old_saree_id', v_exchange.old_saree_id,
      'new_saree_ids', v_exchange.new_saree_ids,
      'old_item_price', v_exchange.old_item_price,
      'total_before', v_exchange.total_before,
      'total_after', v_exchange.total_after,
      'refund_amount', v_exchange.refund_amount,
      'refund_method', v_exchange.refund_method,
      'items', (
        select coalesce(jsonb_agg(
          jsonb_build_object(
            'saree_id', ii.saree_id,
            'name', s.name,
            'price', ii.price,
            'status', ii.status
          ) order by ii.saree_id
        ), '[]'::jsonb)
        from public.invoice_items ii
        join public.sarees s on s.id = ii.saree_id
        where ii.invoice_id = v_invoice.id
      )
    );
  end if;

  select i.* into v_invoice
  from public.invoices i
  join public.invoice_items ii on ii.invoice_id = i.id
  where ii.saree_id = p_old_saree_id
    and ii.status = 'sold'
  order by i.created_at desc
  limit 1
  for update of i;
  if not found then
    raise exception 'Previous saree code was not found in an active sale';
  end if;

  select * into v_old_item
  from public.invoice_items ii
  where ii.invoice_id = v_invoice.id
    and ii.saree_id = p_old_saree_id
  for update;
  if not found then
    raise exception 'Previous saree sale could not be verified';
  end if;
  if v_old_item.status <> 'sold' then
    raise exception 'Previous saree has already been returned or exchanged';
  end if;

  select * into v_old_saree
  from public.sarees s
  where s.id = p_old_saree_id
  for update;
  if not found then
    raise exception 'Previous saree is no longer eligible for exchange';
  end if;
  if v_old_saree.status <> 'sold' or v_old_saree.sold_at is null
    or v_old_saree.sold_at < now() - interval '30 days' then
    raise exception 'Exchanges are allowed only within 30 days of the saree sale';
  end if;

  select array_agg(distinct id order by id)
  into v_ids
  from unnest(coalesce(p_replacement_saree_ids, array[]::text[])) id;
  v_ids := coalesce(v_ids, array[]::text[]);
  if cardinality(v_ids) = 0 then
    raise exception 'No replacement sarees selected';
  end if;
  if exists (
    select 1
    from public.invoice_items ii
    where ii.invoice_id = v_invoice.id
      and ii.saree_id = any(v_ids)
  ) then
    raise exception 'A replacement saree already appears on this invoice';
  end if;

  select count(*), coalesce(sum(s.price), 0)
  into v_count, v_new_items_subtotal
  from (
    select s.*
    from public.sarees s
    where s.id = any(v_ids)
      and s.status = 'available'
    order by s.id
    for update
  ) s;
  if v_count <> cardinality(v_ids) then
    raise exception 'One or more replacement sarees are unavailable';
  end if;

  v_old_total := v_invoice.total;
  v_old_subtotal := v_invoice.subtotal;
  v_new_subtotal := v_old_subtotal - v_old_item.price + v_new_items_subtotal;
  if v_new_subtotal < 0 then
    raise exception 'The replacement would make the invoice subtotal invalid';
  end if;
  v_new_discount := least(v_invoice.discount, v_new_subtotal);
  v_new_total := v_new_subtotal - v_new_discount;

  insert into public.invoice_items (invoice_id, saree_id, price)
  select v_invoice.id, s.id, s.price
  from public.sarees s
  where s.id = any(v_ids)
  order by s.id;

  update public.sarees s
  set status = 'sold', sold_at = now()
  where s.id = any(v_ids);

  update public.invoice_items
  set status = 'returned'
  where id = v_old_item.id;

  update public.sarees
  set status = 'available', sold_at = null
  where id = p_old_saree_id;

  update public.invoices
  set subtotal = v_new_subtotal,
      discount = v_new_discount,
      total = v_new_total
  where id = v_invoice.id;

  insert into public.returns (
    invoice_id, saree_id, refund_amount, credit_amount, refund_method, reason
  ) values (
    v_invoice.id, p_old_saree_id, 0, 0, 'Exchange Credit',
    'Replaced on invoice ' || v_invoice.invoice_number
  );

  select coalesce(sum(p.amount), 0)
  into v_total_paid
  from public.invoice_payments p
  where p.invoice_id = v_invoice.id;
  select coalesce(sum(r.credit_amount), 0)
  into v_return_credits
  from public.returns r
  where r.invoice_id = v_invoice.id;
  select
    coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = v_invoice.id), 0)
    + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = v_invoice.id), 0)
  into v_previous_exchange_refunds;

  v_refund_amount := greatest(
    v_total_paid - v_previous_exchange_refunds + v_return_credits - v_new_total,
    0
  );
  v_balance_due := greatest(
    v_new_total - v_total_paid - v_return_credits + v_previous_exchange_refunds + v_refund_amount,
    0
  );

  insert into public.invoice_exchanges (
    idempotency_key, invoice_id, old_saree_id, new_saree_ids,
    old_item_price, total_before, total_after, refund_amount, refund_method
  ) values (
    p_idempotency_key, v_invoice.id, p_old_saree_id, v_ids,
    v_old_item.price, v_old_total, v_new_total, v_refund_amount, p_refund_method
  ) returning * into v_exchange;

  return jsonb_build_object(
    'invoice_number', v_invoice.invoice_number,
    'public_token', v_invoice.public_token,
    'customer_name', v_invoice.customer_name,
    'customer_phone', v_invoice.customer_phone,
    'subtotal', v_new_subtotal,
    'discount', v_new_discount,
    'total', v_new_total,
    'amount_paid', v_total_paid,
    'balance_due', v_balance_due,
    'old_saree_id', p_old_saree_id,
    'new_saree_ids', v_ids,
    'old_item_price', v_old_item.price,
    'total_before', v_old_total,
    'total_after', v_new_total,
    'refund_amount', v_refund_amount,
    'refund_method', p_refund_method,
    'items', (
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'saree_id', ii.saree_id,
          'name', s.name,
          'price', ii.price,
          'status', ii.status
        ) order by ii.saree_id
      ), '[]'::jsonb)
      from public.invoice_items ii
      join public.sarees s on s.id = ii.saree_id
      where ii.invoice_id = v_invoice.id
    )
  );
end;
$$;

revoke execute on function public.complete_exchange(uuid, text, text[], text) from public, anon;
grant execute on function public.complete_exchange(uuid, text, text[], text) to authenticated;

-- Locks one invoice line so a saree can only be refunded once.
create or replace function public.return_saree(
  p_invoice_id uuid,
  p_saree_id text,
  p_refund_amount numeric,
  p_refund_method text,
  p_reason text default null,
  p_mark_damaged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_item public.invoice_items%rowtype;
  v_total_paid numeric(10,2);
  v_previous_returns numeric(10,2);
  v_balance_due numeric(10,2);
  v_exchange_refunds numeric(10,2);
  v_item_returnable numeric(10,2);
  v_credit_applied numeric(10,2);
  v_refund_amount numeric(10,2);
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end;

  if p_refund_amount is null or p_refund_amount < 0 then
    raise exception 'Refund amount must be zero or positive';
  end;

  select * into v_invoice
  from public.invoices i
  where i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'Invoice not found';
  end if;

  select * into v_item
  from public.invoice_items ii
  where ii.invoice_id = p_invoice_id
    and ii.saree_id = p_saree_id
  for update;

  if not found then
    raise exception 'Saree is not an item on this invoice';
  end if;
  if v_item.status = 'returned' then
    raise exception 'Saree has already been returned';
  end if;

  v_item_returnable := round(
    v_item.price - case
      when v_invoice.subtotal > 0 then v_invoice.discount * v_item.price / v_invoice.subtotal
      else 0
    end,
    2
  );
  if p_refund_amount > v_item_returnable then
    raise exception 'Return value cannot exceed the discounted item price of %', v_item_returnable;
  end if;

  select coalesce(sum(p.amount), 0)
  into v_total_paid
  from public.invoice_payments p
  where p.invoice_id = p_invoice_id;

  select coalesce(sum(r.credit_amount), 0)
  into v_previous_returns
  from public.returns r
  where r.invoice_id = p_invoice_id;

  select
    coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = p_invoice_id), 0)
    + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = p_invoice_id), 0)
  into v_exchange_refunds;

  v_balance_due := greatest(v_invoice.total - v_total_paid - v_previous_returns + v_exchange_refunds, 0);
  v_credit_applied := least(p_refund_amount, v_balance_due);
  v_refund_amount := p_refund_amount - v_credit_applied;

  update public.invoice_items
  set status = 'returned'
  where id = v_item.id;

  insert into public.returns (
    invoice_id, saree_id, refund_amount, credit_amount, refund_method, reason
  ) values (
    p_invoice_id, p_saree_id, v_refund_amount, v_credit_applied, p_refund_method, p_reason
  );

  update public.sarees
  set status = case when p_mark_damaged then 'damaged' else 'available' end,
      sold_at = null
  where id = p_saree_id;

  return jsonb_build_object(
    'success', true,
    'saree_id', p_saree_id,
    'credit_applied', v_credit_applied,
    'refund_amount', v_refund_amount,
    'balance_due', greatest(v_balance_due - v_credit_applied, 0)
  );
end;
$$;

revoke execute on function public.return_saree(uuid, text, numeric, text, text, boolean) from public, anon;
grant execute on function public.return_saree(uuid, text, numeric, text, text, boolean) to authenticated;

-- Records a later payment without allowing collection above the remaining balance.
create or replace function public.record_invoice_payment(
  p_invoice_id uuid,
  p_amount numeric,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_total_paid numeric(10,2);
  v_return_value numeric(10,2);
  v_exchange_refunds numeric(10,2);
  v_balance_due numeric(10,2);
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;

  select * into v_invoice
  from public.invoices i
  where i.id = p_invoice_id
  for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if nullif(trim(coalesce(v_invoice.customer_name, '')), '') is null then
    raise exception 'Customer name is required before recording a payment';
  end if;

  select coalesce(sum(p.amount), 0)
  into v_total_paid
  from public.invoice_payments p
  where p.invoice_id = p_invoice_id;
  select coalesce(sum(r.credit_amount), 0)
  into v_return_value
  from public.returns r
  where r.invoice_id = p_invoice_id;
  select
    coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = p_invoice_id), 0)
    + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = p_invoice_id), 0)
  into v_exchange_refunds;

  v_balance_due := greatest(v_invoice.total - v_total_paid - v_return_value + v_exchange_refunds, 0);
  if p_amount > v_balance_due then
    raise exception 'Payment exceeds the outstanding balance of %', v_balance_due;
  end if;

  insert into public.invoice_payments (invoice_id, amount, payment_method)
  values (p_invoice_id, p_amount, p_payment_method);

  v_total_paid := v_total_paid + p_amount;
  v_balance_due := greatest(v_invoice.total - v_total_paid - v_return_value + v_exchange_refunds, 0);

  return jsonb_build_object(
    'amount_paid', v_total_paid,
    'balance_due', v_balance_due
  );
end;
$$;

revoke execute on function public.record_invoice_payment(uuid, numeric, text) from public, anon;
grant execute on function public.record_invoice_payment(uuid, numeric, text) to authenticated;

-- Corrects a saved payment while preserving the previous values for audit.
create or replace function public.update_invoice_payment(
  p_payment_id uuid,
  p_amount numeric,
  p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices%rowtype;
  v_payment public.invoice_payments%rowtype;
  v_total_paid numeric(10,2);
  v_other_paid numeric(10,2);
  v_return_credits numeric(10,2);
  v_exchange_refunds numeric(10,2);
  v_max_payment numeric(10,2);
  v_balance_due numeric(10,2);
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Corrected payment must be greater than zero';
  end if;
  if p_payment_method is null or p_payment_method not in ('UPI', 'Cash', 'Card', 'Exchange') then
    raise exception 'Invalid payment method';
  end if;

  select i.* into v_invoice
  from public.invoices i
  join public.invoice_payments p on p.invoice_id = i.id
  where p.id = p_payment_id
  for update of i;
  if not found then
    raise exception 'Invoice payment not found';
  end if;

  select * into v_payment
  from public.invoice_payments p
  where p.id = p_payment_id
    and p.invoice_id = v_invoice.id
  for update;
  if not found then
    raise exception 'Invoice payment not found';
  end if;

  select coalesce(sum(p.amount), 0)
  into v_total_paid
  from public.invoice_payments p
  where p.invoice_id = v_invoice.id;

  select coalesce(sum(r.credit_amount), 0)
  into v_return_credits
  from public.returns r
  where r.invoice_id = v_invoice.id;

  select
    coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = v_invoice.id), 0)
    + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = v_invoice.id), 0)
  into v_exchange_refunds;

  v_other_paid := v_total_paid - v_payment.amount;
  v_max_payment := greatest(v_invoice.total - v_other_paid - v_return_credits + v_exchange_refunds, 0);
  if p_amount > v_max_payment then
    raise exception 'Corrected payment exceeds the maximum allowed amount of %', v_max_payment;
  end if;

  if p_amount <> v_payment.amount or p_payment_method <> v_payment.payment_method then
    insert into public.invoice_payment_edits (
      invoice_id, payment_id, previous_amount, new_amount,
      previous_method, new_method, edited_by
    ) values (
      v_invoice.id, v_payment.id, v_payment.amount, p_amount,
      v_payment.payment_method, p_payment_method, auth.uid()
    );

    update public.invoice_payments
    set amount = p_amount,
        payment_method = p_payment_method
    where id = v_payment.id;
  end if;

  v_total_paid := v_other_paid + p_amount;
  v_balance_due := greatest(v_invoice.total - v_total_paid - v_return_credits + v_exchange_refunds, 0);

  return jsonb_build_object(
    'amount_paid', v_total_paid,
    'balance_due', v_balance_due
  );
end;
$$;

revoke execute on function public.update_invoice_payment(uuid, numeric, text) from public, anon;
grant execute on function public.update_invoice_payment(uuid, numeric, text) to authenticated;

-- Public receipt lookup exposes no phone number or other invoice-private fields.
create or replace function public.get_bill_by_token(p_token uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'invoice_number', i.invoice_number,
    'customer_name', i.customer_name,
    'payment_method', i.payment_method,
    'subtotal', i.subtotal,
    'discount', i.discount,
    'total', i.total,
    'previous_bills_paid', i.previous_bills_paid,
    'amount_received_at_sale', i.amount_received_at_sale,
    'amount_paid', coalesce((
      select sum(p.amount)
      from public.invoice_payments p
      where p.invoice_id = i.id
    ), 0),
    'balance_due', greatest(
      i.total
      - coalesce((select sum(p.amount) from public.invoice_payments p where p.invoice_id = i.id), 0)
      - coalesce((select sum(r.credit_amount) from public.returns r where r.invoice_id = i.id), 0)
      + coalesce((select sum(e.refund_amount) from public.exchanges e where e.new_invoice_id = i.id), 0)
      + coalesce((select sum(ie.refund_amount) from public.invoice_exchanges ie where ie.invoice_id = i.id), 0),
      0
    ),
    'payments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'amount', p.amount,
          'payment_method', p.payment_method,
          'paid_at', p.paid_at
        ) order by p.paid_at
      )
      from public.invoice_payments p
      where p.invoice_id = i.id
    ), '[]'::jsonb),
    'exchange', (
      select jsonb_build_object(
        'old_saree_id', e.old_saree_id,
        'trade_in_value', e.trade_in_value,
        'credit_applied', e.credit_applied,
        'refund_amount', e.refund_amount,
        'refund_method', e.refund_method
      )
      from public.exchanges e
      where e.new_invoice_id = i.id
    ),
    'invoice_exchanges', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'old_saree_id', ie.old_saree_id,
          'new_saree_ids', ie.new_saree_ids,
          'old_item_price', ie.old_item_price,
          'total_before', ie.total_before,
          'total_after', ie.total_after,
          'refund_amount', ie.refund_amount,
          'refund_method', ie.refund_method,
          'created_at', ie.created_at
        ) order by ie.created_at
      )
      from public.invoice_exchanges ie
      where ie.invoice_id = i.id
    ), '[]'::jsonb),
    'created_at', i.created_at,
    'items', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'saree_id', ii.saree_id,
          'name', s.name,
          'fabric', s.fabric,
          'price', ii.price,
          'status', ii.status
        ) order by ii.saree_id
      ) filter (where ii.id is not null),
      '[]'::jsonb
    )
  )
  from public.invoices i
  left join public.invoice_items ii on ii.invoice_id = i.id
  left join public.sarees s on s.id = ii.saree_id
  where i.public_token = p_token
  group by i.id;
$$;

revoke execute on function public.get_bill_by_token(uuid) from public;
grant execute on function public.get_bill_by_token(uuid) to anon, authenticated;

notify pgrst, 'reload schema';
