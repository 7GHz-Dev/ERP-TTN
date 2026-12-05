-- ข้อมูลรถ: หัวลาก หางกึ่งพ่วง พขร. (รถบริษัท/รถร่วม) วันไม่ว่าง รอบเช็คความพร้อม

create table public.heads (
  id uuid primary key default gen_random_uuid(),
  plate text not null unique,
  province text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.trailers (
  id uuid primary key default gen_random_uuid(),
  plate text not null unique,
  province text,
  head_id uuid unique references public.heads on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.drivers (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  kind text not null check (kind in ('company', 'partner')),
  name text not null,
  phone text,
  employment text not null default 'employed' check (employment in ('employed', 'resigned')),
  active boolean not null default true,
  head_id uuid unique references public.heads on delete set null,
  plate_text text,
  note text,
  created_at timestamptz not null default now()
);

alter table public.jobs add constraint jobs_driver_fk foreign key (driver_id) references public.drivers on delete set null;

create table public.driver_unavailability (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers on delete cascade,
  date_from date not null,
  date_to date not null,
  reason text not null check (reason in ('ลา', 'ซ่อมรถ', 'อื่นๆ')),
  note text,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  check (date_to >= date_from)
);
create index driver_unavailability_dates_idx on public.driver_unavailability (date_from, date_to);

create table public.readiness_rounds (
  id uuid primary key default gen_random_uuid(),
  plan_date date not null,
  sent_by uuid references auth.users on delete set null,
  sent_at timestamptz not null default now(),
  replied_at timestamptz,
  replied_by uuid references auth.users on delete set null
);
create index readiness_rounds_date_idx on public.readiness_rounds (plan_date, sent_at desc);

create table public.readiness_items (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.readiness_rounds on delete cascade,
  driver_id uuid not null references public.drivers on delete cascade,
  result text check (result in ('ready', 'not_ready')),
  note text,
  available_from date,
  unique (round_id, driver_id)
);

do $$
declare t text;
begin
  foreach t in array array['heads', 'trailers', 'drivers', 'driver_unavailability', 'readiness_rounds', 'readiness_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.my_role() is not null)', t || '_select', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
  foreach t in array array['heads', 'trailers', 'drivers'] loop
    execute format($p$create policy %I on public.%I for all to authenticated
      using (public.is_role('planner', 'admin')) with check (public.is_role('planner', 'admin'))$p$, t || '_write', t);
  end loop;
end $$;

create policy driver_unavailability_write on public.driver_unavailability for all to authenticated
  using (public.is_role('planner', 'readiness', 'admin')) with check (public.is_role('planner', 'readiness', 'admin'));
-- รอบเช็คความพร้อม: เขียนผ่านฟังก์ชัน (งาน 12) เท่านั้น
revoke insert, update, delete on public.readiness_rounds, public.readiness_items from authenticated;
