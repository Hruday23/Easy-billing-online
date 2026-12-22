create extension if not exists pgcrypto;

-- Sequential hang-tag and bill number sources.
create sequence if not exists public.saree_id_seq start with 1001;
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
  id text primary key default ('SR-' || nextval('public.saree_id_seq')::text),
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

create index if not exists sarees_status_idx on public.sarees(status);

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
  created_at timestamptz not null default now()
);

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

-- Row-level policies are the database boundary; UI checks are not authorization.
alter table public.sarees enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.returns enable row level security;

drop policy if exists "admins all admin_users" on public.admin_users;
create policy "admins all admin_users" on public.admin_users
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all sarees" on public.sarees;
create policy "admins all sarees" on public.sarees
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "public published available sarees" on public.sarees;
create policy "public published available sarees" on public.sarees
  for select to anon using (status = 'available' and is_published = true);

drop policy if exists "admins all invoices" on public.invoices;
create policy "admins all invoices" on public.invoices
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all invoice_items" on public.invoice_items;
create policy "admins all invoice_items" on public.invoice_items
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins all returns" on public.returns;
create policy "admins all returns" on public.returns
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Table grants enable API operations; RLS still limits authenticated access to admins.
grant usage on schema public to anon, authenticated;
grant select on public.sarees to anon;
grant select, insert, update, delete on public.sarees to authenticated;
grant select, insert, update, delete on public.admin_users to authenticated;
grant select, insert, update, delete on public.invoices to authenticated;
grant select, insert, update, delete on public.invoice_items to authenticated;
grant select, insert, update, delete on public.returns to authenticated;
grant usage on sequence public.saree_id_seq to authenticated;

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
  p_discount numeric default 0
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
  v_phone text;
  v_clean_phone text;
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end;

  select * into v_invoice
  from public.invoices i
  where i.idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object(
      'invoice_number', v_invoice.invoice_number,
      'public_token', v_invoice.public_token,
      'total', v_invoice.total
    );
  end if;

  select array_agg(distinct id order by id)
  into v_ids
  from unnest(coalesce(p_saree_ids, array[]::text[])) id;
  v_ids := coalesce(v_ids, array[]::text[]);
  if cardinality(v_ids) = 0 then
    raise exception 'No sarees selected';
  end if;

  v_phone := regexp_replace(coalesce(p_customer_phone,''), '[^0-9]', '', 'g');
  v_clean_phone := case
    when length(v_phone) >= 10 then right(v_phone, 10)
    else null
  end;

  if p_discount is null or p_discount < 0 then
    raise exception 'Discount must be zero or positive';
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

  insert into public.invoices (
    idempotency_key, customer_name, customer_phone, payment_method,
    subtotal, discount, total
  ) values (
    p_idempotency_key, nullif(trim(coalesce(p_customer_name,'')), ''),
    v_clean_phone, p_payment_method, v_subtotal, coalesce(p_discount,0), v_total
  )
  returning * into v_invoice;

  insert into public.invoice_items (invoice_id, saree_id, price)
  select v_invoice.id, s.id, s.price
  from public.sarees s
  where s.id = any(v_ids)
  order by s.id;

  update public.sarees s
  set status = 'sold', sold_at = now()
  where s.id = any(v_ids);

  return jsonb_build_object(
    'invoice_number', v_invoice.invoice_number,
    'public_token', v_invoice.public_token,
    'total', v_invoice.total
  );
end;
$$;

revoke execute on function public.complete_sale(uuid, text[], text, text, text, numeric) from public, anon;
grant execute on function public.complete_sale(uuid, text[], text, text, text, numeric) to authenticated;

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
  v_item public.invoice_items%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Unauthorized';
  end;

  if p_refund_amount is null or p_refund_amount < 0 then
    raise exception 'Refund amount must be zero or positive';
  end;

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

  update public.invoice_items
  set status = 'returned'
  where id = v_item.id;

  insert into public.returns (
    invoice_id, saree_id, refund_amount, refund_method, reason
  ) values (
    p_invoice_id, p_saree_id, p_refund_amount, p_refund_method, p_reason
  );

  update public.sarees
  set status = case when p_mark_damaged then 'damaged' else 'available' end,
      sold_at = null
  where id = p_saree_id;

  return jsonb_build_object('success', true, 'saree_id', p_saree_id);
end;
$$;

revoke execute on function public.return_saree(uuid, text, numeric, text, text, boolean) from public, anon;
grant execute on function public.return_saree(uuid, text, numeric, text, text, boolean) to authenticated;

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
