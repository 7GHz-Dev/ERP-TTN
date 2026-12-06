-- รถร่วม: ข้อมูลผู้รับเงิน (ประเภทผู้รับเงิน ชื่อผู้เสียภาษี ชื่อบัญชี บัญชีธนาคาร เลขที่บัญชี) ตามชีต Data - รถร่วม
-- เก็บแยกจาก drivers เพราะเป็นข้อมูลบัญชีธนาคาร: อ่านได้เฉพาะ admin / planner / account · แก้ได้เฉพาะ admin / planner
-- (drivers อ่านได้ทุกบทบาท จึงไม่เก็บไว้ในตารางเดียวกัน)

create table public.partner_payees (
  driver_id uuid primary key references public.drivers on delete cascade,
  payee_type text,
  tax_name text,
  account_name text,
  bank text,
  account_no text,
  updated_at timestamptz not null default now()
);

alter table public.partner_payees enable row level security;
revoke all on public.partner_payees from anon;
create policy partner_payees_select on public.partner_payees for select to authenticated
  using (public.is_role('admin', 'planner', 'account'));
create policy partner_payees_write on public.partner_payees for all to authenticated
  using (public.is_role('admin', 'planner')) with check (public.is_role('admin', 'planner'));

-- fleet_sync: เหมือนเดิม เพิ่มการบันทึกผู้รับเงินของรถร่วม (p.partners[].payee)
create or replace function public.fleet_sync(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  v_id uuid;
  v_head uuid;
  v_new boolean;
  v_ids uuid[] := '{}';
  v_heads text[];
  v_trails text[];
  n int;
  c_add int := 0; c_upd int := 0; c_res int := 0; h_add int := 0; t_add int := 0;
  h_off int := 0; t_off int := 0; p_add int := 0; p_upd int := 0; p_off int := 0;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501'; end if;
  if jsonb_typeof(p->'company') is distinct from 'array' or jsonb_typeof(p->'partners') is distinct from 'array' then
    raise exception 'ข้อมูลจากชีตไม่ครบ (ต้องมีทั้งรถบริษัทและรถร่วม)';
  end if;
  lock table public.drivers, public.heads, public.trailers in share row exclusive mode;

  select coalesce(array_agg(distinct e->'head'->>'plate') filter (where e->'head'->>'plate' is not null), '{}'),
         coalesce(array_agg(distinct e->'trailer'->>'plate') filter (where e->'trailer'->>'plate' is not null), '{}')
    into v_heads, v_trails from jsonb_array_elements(p->'company') e;

  -- หัวลาก / หาง: เพิ่มหรือเปิดใช้ตามชีต ที่ไม่อยู่ในชีตปิดใช้งาน
  for r in select distinct on (e->'head'->>'plate') e->'head' from jsonb_array_elements(p->'company') e where e->'head'->>'plate' is not null loop
    insert into public.heads (plate, province) values (r->>'plate', r->>'province')
      on conflict (plate) do update set province = coalesce(excluded.province, public.heads.province), active = true
      returning (xmax = 0) into v_new;
    if v_new then h_add := h_add + 1; end if;
  end loop;
  for r in select distinct on (e->'trailer'->>'plate') e->'trailer' from jsonb_array_elements(p->'company') e where e->'trailer'->>'plate' is not null loop
    insert into public.trailers (plate, province) values (r->>'plate', r->>'province')
      on conflict (plate) do update set province = coalesce(excluded.province, public.trailers.province), active = true
      returning (xmax = 0) into v_new;
    if v_new then t_add := t_add + 1; end if;
  end loop;
  update public.heads set active = false where active and plate <> all (v_heads);
  get diagnostics h_off = row_count;
  update public.trailers set active = false where active and plate <> all (v_trails);
  get diagnostics t_off = row_count;

  -- พขร. รถบริษัท: ผูกใหม่ตามชีต
  update public.drivers set head_id = null where kind = 'company' and head_id is not null;
  update public.trailers set head_id = null where head_id is not null;
  for r in select e from jsonb_array_elements(p->'company') e loop
    if coalesce(trim(r->>'name'), '') = '' then continue; end if;
    select id into v_head from public.heads where plate = r->'head'->>'plate';
    if v_head is not null and exists (select 1 from public.drivers where head_id = v_head) then
      raise exception 'หัวลาก % อยู่กับ พขร. มากกว่า 1 คนในชีต', r->'head'->>'plate';
    end if;
    select id into v_id from public.drivers
     where kind = 'company' and regexp_replace(name, '\s', '', 'g') = regexp_replace(r->>'name', '\s', '', 'g')
     order by code limit 1;
    if v_id is null then
      insert into public.drivers (code, kind, name, phone, head_id)
      values (public.fleet_next_code('C'),
              'company', r->>'name', r->>'phone', v_head)
      returning id into v_id;
      c_add := c_add + 1;
    else
      update public.drivers set name = r->>'name', phone = r->>'phone', employment = 'employed', active = true, head_id = v_head where id = v_id;
      c_upd := c_upd + 1;
    end if;
    v_ids := v_ids || v_id;
    if v_head is not null and r->'trailer'->>'plate' is not null then
      if exists (select 1 from public.trailers where plate = r->'trailer'->>'plate' and head_id is not null) then
        raise exception 'หาง % อยู่กับ พขร. มากกว่า 1 คนในชีต', r->'trailer'->>'plate';
      end if;
      update public.trailers set head_id = v_head where plate = r->'trailer'->>'plate';
    end if;
  end loop;
  update public.drivers set employment = 'resigned', head_id = null where kind = 'company' and employment = 'employed' and id <> all (v_ids);
  get diagnostics c_res = row_count;

  -- รถร่วม
  v_ids := '{}';
  for r in select e from jsonb_array_elements(p->'partners') e loop
    if coalesce(trim(r->>'name'), '') = '' then continue; end if;
    select id into v_id from public.drivers
     where kind = 'partner' and regexp_replace(name, '\s', '', 'g') = regexp_replace(r->>'name', '\s', '', 'g') and id <> all (v_ids)
     order by code limit 1;
    if v_id is null then
      insert into public.drivers (code, kind, name, plate_text, phone, note)
      values (public.fleet_next_code('P'),
              'partner', r->>'name', r->>'plate_text', r->>'phone', r->>'note')
      returning id into v_id;
      p_add := p_add + 1;
    else
      update public.drivers set name = r->>'name', plate_text = r->>'plate_text', phone = r->>'phone', note = r->>'note', active = true where id = v_id;
      p_upd := p_upd + 1;
    end if;
    v_ids := v_ids || v_id;
    -- ผู้รับเงินตามชีต: ชีตไม่ให้มา หรือว่างทุกช่อง = ไม่มีข้อมูลผู้รับเงิน
    if jsonb_typeof(r->'payee') = 'object' and exists (select 1 from jsonb_each_text(r->'payee') kv where coalesce(trim(kv.value), '') <> '') then
      insert into public.partner_payees (driver_id, payee_type, tax_name, account_name, bank, account_no)
      values (v_id, r->'payee'->>'payee_type', r->'payee'->>'tax_name', r->'payee'->>'account_name', r->'payee'->>'bank', r->'payee'->>'account_no')
      on conflict (driver_id) do update set payee_type = excluded.payee_type, tax_name = excluded.tax_name,
        account_name = excluded.account_name, bank = excluded.bank, account_no = excluded.account_no, updated_at = now();
    else
      delete from public.partner_payees where driver_id = v_id;
    end if;
  end loop;
  update public.drivers set active = false where kind = 'partner' and active and id <> all (v_ids);
  get diagnostics p_off = row_count;

  return jsonb_build_object(
    'company_added', c_add, 'company_updated', c_upd, 'company_resigned', c_res, 'heads_added', h_add, 'trailers_added', t_add,
    'heads_off', h_off, 'trailers_off', t_off, 'partners_added', p_add, 'partners_updated', p_upd, 'partners_off', p_off);
end $$;
