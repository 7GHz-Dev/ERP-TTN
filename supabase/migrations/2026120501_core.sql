-- โครงหลัก: ผู้ใช้ (บทบาท) + ตัวเลือก (lookups)
create extension if not exists pgcrypto with schema extensions;

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique,
  display_name text not null default '',
  role text not null check (role in ('admin', 'sale', 'account', 'manager', 'planner', 'readiness')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- บทบาทของผู้ใช้ที่ล็อกอินอยู่ · ผู้ใช้ที่ถูกปิดได้ null (ทุกนโยบายจึงปฏิเสธ แม้ token ยังไม่หมดอายุ)
create function public.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.active
$$;

create function public.is_role(variadic roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role() = any(roles), false)
$$;

revoke execute on function public.my_role() from public, anon;
revoke execute on function public.is_role(text[]) from public, anon;
grant execute on function public.my_role() to authenticated, service_role;
grant execute on function public.is_role(text[]) to authenticated, service_role;

alter table public.profiles enable row level security;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() and active or public.is_role('admin'));
revoke insert, update, delete on public.profiles from anon, authenticated;

create table public.lookups (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('service_type', 'description', 'place', 'customer', 'shipping_line', 'revenue_type')),
  code text,
  label text not null,
  detail text,
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (kind, label)
);

alter table public.lookups enable row level security;
create policy lookups_select on public.lookups for select to authenticated using (public.my_role() is not null);
create policy lookups_insert on public.lookups for insert to authenticated with check (public.is_role('admin'));
create policy lookups_update on public.lookups for update to authenticated using (public.is_role('admin')) with check (public.is_role('admin'));
create policy lookups_delete on public.lookups for delete to authenticated using (public.is_role('admin'));
revoke all on public.lookups from anon;
