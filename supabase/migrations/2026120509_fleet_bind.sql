-- ผูกหัวลากกับ พขร. / หางกับหัวลาก · เลือกของที่ผูกกับคนอื่นอยู่ = สลับกันในครั้งเดียว

create function public.fleet_set_head(p_driver uuid, p_head uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old uuid; v_other uuid;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501'; end if;
  perform 1 from public.drivers where kind = 'company' for update;
  select head_id into v_old from public.drivers where id = p_driver and kind = 'company';
  if not found then raise exception 'ไม่พบ พขร. รถบริษัท'; end if;
  if p_head is not distinct from v_old then return; end if;
  select id into v_other from public.drivers where head_id = p_head and id <> p_driver;
  update public.drivers set head_id = null where id = p_driver;
  if v_other is not null then update public.drivers set head_id = v_old where id = v_other; end if;
  update public.drivers set head_id = p_head where id = p_driver;
end $$;

create function public.fleet_set_trailer(p_head uuid, p_trailer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_old uuid; v_other_head uuid;
begin
  if not public.is_role('planner', 'admin') then raise exception 'ไม่มีสิทธิ์แก้ข้อมูลรถ' using errcode = '42501'; end if;
  perform 1 from public.trailers for update;
  if not exists (select 1 from public.heads where id = p_head) then raise exception 'ไม่พบหัวลาก'; end if;
  select id into v_old from public.trailers where head_id = p_head;
  if p_trailer is not distinct from v_old then return; end if;
  if p_trailer is not null then
    select head_id into v_other_head from public.trailers where id = p_trailer;
    if not found then raise exception 'ไม่พบหางกึ่งพ่วง'; end if;
    update public.trailers set head_id = null where id = p_trailer;
  end if;
  if v_old is not null then update public.trailers set head_id = v_other_head where id = v_old; end if;
  if p_trailer is not null then update public.trailers set head_id = p_head where id = p_trailer; end if;
end $$;

revoke execute on function public.fleet_set_head(uuid, uuid), public.fleet_set_trailer(uuid, uuid) from public, anon;
grant execute on function public.fleet_set_head(uuid, uuid), public.fleet_set_trailer(uuid, uuid) to authenticated;
