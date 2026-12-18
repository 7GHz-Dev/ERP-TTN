-- Supabase โหลด safeupdate ให้ทุกคำสั่งที่มาจากเว็บ (role authenticator): UPDATE ที่ไม่มี WHERE ถูกปฏิเสธ
-- ("UPDATE requires a WHERE clause") → ออกใบเบิกด้วยเลขรันอัตโนมัติ และตั้งค่าเลขรันถัดไป ใช้ไม่ได้
-- ตาราง advance_voucher_counter มีแถวเดียว (primary key singleton) จึงใส่ where singleton
do $$
declare f regprocedure; def text; fixed text;
begin
  foreach f in array array['public.advance_issue_voucher(uuid,integer,integer,jsonb)'::regprocedure,
                           'public.advance_set_next_number(integer)'::regprocedure] loop
    def := pg_get_functiondef(f);
    fixed := regexp_replace(def, '(update public\.advance_voucher_counter set next_no=[a-z_]+);', '\1 where singleton;', 'g');
    if fixed = def then raise exception 'ไม่พบ UPDATE ที่ต้องแก้ใน %', f; end if;
    execute fixed;
  end loop;
end $$;
