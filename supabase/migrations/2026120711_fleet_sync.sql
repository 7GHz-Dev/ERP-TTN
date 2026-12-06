-- ข้อมูลรถ: Google Sheet เป็นหลัก · fleet_sync รับข้อมูลที่อ่านจากชีตแล้วทำให้ฐานข้อมูลตรงกับชีตใน transaction เดียว
-- p = {company: [{name, phone, head: {plate, province}, trailer: {plate, province}}], partners: [{name, plate_text, phone, note}]}
-- จับคู่คนขับด้วยชื่อ (ไม่สนช่องว่าง) หัว/หางด้วยทะเบียน · อะไรที่ไม่อยู่ในชีต = ปิดใช้งาน / ลาออก ไม่ลบ (งานเก่ายังอ้างถึงได้)
-- การผูก พขร. + หัว + หาง ตั้งตามชีตทุกครั้ง

-- รหัสถัดไป เช่น C11, P15, P100 (อย่างน้อย 2 หลัก ไม่ตัดหลักเกิน)
create or replace function public.fleet_next_code(p_prefix text) returns text
language sql stable set search_path = '' as $$
  select p_prefix || lpad(n::text, greatest(2, length(n::text)), '0')
    from (select coalesce(max(substring(code from 2)::int), 0) + 1 n from public.drivers where code ~ ('^' || p_prefix || '\d+$')) x
$$;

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
  end loop;
  update public.drivers set active = false where kind = 'partner' and active and id <> all (v_ids);
  get diagnostics p_off = row_count;

  return jsonb_build_object(
    'company_added', c_add, 'company_updated', c_upd, 'company_resigned', c_res, 'heads_added', h_add, 'trailers_added', t_add,
    'heads_off', h_off, 'trailers_off', t_off, 'partners_added', p_add, 'partners_updated', p_upd, 'partners_off', p_off);
end $$;

revoke execute on function public.fleet_sync(jsonb), public.fleet_next_code(text) from public, anon;
grant execute on function public.fleet_sync(jsonb) to authenticated;
