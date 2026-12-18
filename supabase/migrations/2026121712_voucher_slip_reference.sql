-- Expose the transfer reference separately from the running voucher number.
create or replace view public.advance_voucher_queue with (security_invoker=true) as
select l.id,l.job_id,j.job_no,j.container_no,j.bl_no,l.driver_name,l.gross,l.attachments,l.planned_only,l.office_status,
  coalesce(v.issue_date,j.effective_date,l.doc_date) as issue_date,v.number,v.author,v.revision,
  coalesce(v.plates,nullif(concat_ws(' - ',nullif(trim(concat_ws(' ',h.plate,h.province)),''),nullif(trim(concat_ws(' ',t.plate,t.province)),'')),''),d.plate_text,'') as plates,
  l.ref as transaction_no, case when not l.planned_only then l.doc_date end as transfer_date
from public.company_advance_lines l join public.jobs j on j.id=l.job_id
left join public.advance_vouchers v on v.line_id=l.id
left join public.drivers d on d.id=l.driver_id
left join public.heads h on h.id=d.head_id
left join public.trailers t on t.head_id=h.id
where l.kind='advance';

create function public.advance_issue_voucher_with_slip(p_line uuid,p_number integer,p_revision integer,
  p_file jsonb,p_transaction text,p_transfer_date date)
returns public.advance_vouchers language plpgsql security definer set search_path='' as $$
declare
  l public.company_advance_lines; v public.advance_vouchers; txn text:=nullif(btrim(p_transaction),'');
begin
  if not public.is_role('account','admin') then raise exception 'ไม่มีสิทธิ์ออกใบเบิก'; end if;
  select * into l from public.company_advance_lines where id=p_line and kind='advance' for update;
  if not found then raise exception 'ไม่พบยอดเงินทดรอง'; end if;
  if p_file is not null and txn is null then raise exception 'กรุณาระบุ Transaction No. จากสลิป'; end if;
  if txn is not null and length(txn)>120 then raise exception 'เลข Transaction No. ยาวเกินไป'; end if;
  if txn is not null and p_file is null and jsonb_array_length(l.attachments)=0 then raise exception 'กรุณาแนบสลิปก่อนบันทึกเลขรายการ'; end if;
  if l.office_status<>'pending' and (txn is distinct from nullif(l.ref,'') or
    (p_transfer_date is not null and p_transfer_date is distinct from l.doc_date)) then
    raise exception 'ส่งสำนักงานบัญชีแล้ว กรุณาตรวจสอบก่อนแก้ไขข้อมูลโอน';
  end if;
  v:=public.advance_issue_voucher(p_line,p_number,p_revision,p_file);
  if txn is not null then
    update public.company_advance_lines set ref=txn,doc_date=coalesce(p_transfer_date,doc_date),
      updated_by=auth.uid(),updated_at=clock_timestamp() where id=p_line;
  end if;
  return v;
end $$;
revoke all on function public.advance_issue_voucher_with_slip(uuid,integer,integer,jsonb,text,date) from public,anon,authenticated;
grant execute on function public.advance_issue_voucher_with_slip(uuid,integer,integer,jsonb,text,date) to authenticated;
