-- ลำดับหน้าเก็บเป็นรายหน้า (ไฟล์สแกนแยกหน้า) แทนรายไฟล์: เพิ่มจำนวนสูงสุดจาก 40 เป็น 500 รายการ
alter table public.advance_clearance drop constraint advance_clearance_page_order_check;
alter table public.advance_clearance add constraint advance_clearance_page_order_check
  check (jsonb_typeof(page_order) = 'array' and jsonb_array_length(page_order) <= 500);

do $$ declare def text := pg_get_functiondef('public.advance_clearance_save(uuid,jsonb,jsonb)'::regprocedure);
  pat text := 'jsonb_array_length(p_order) > 40';
begin
  if (length(def) - length(replace(def, pat, ''))) / length(pat) <> 1 then raise exception 'unexpected save definition'; end if;
  execute replace(def, pat, 'jsonb_array_length(p_order) > 500');
end $$;
