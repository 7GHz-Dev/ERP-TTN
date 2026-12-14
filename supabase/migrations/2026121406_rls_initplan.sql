-- ความเร็ว: กฎ RLS เรียก my_role() / is_role() / auth.uid() ผ่าน (select ...) → Postgres คิดครั้งเดียวต่อคำสั่ง (initPlan) แทนทุกแถว
-- วัดจริง 14 ธ.ค. 69 ในฐานะผู้ใช้ที่ล็อกอิน: partner_payees 194 แถว 66 ms → 0.7 ms · drivers + หัว + หาง 61 ms → 1.9 ms · jobs อ่านทุกหน้าเร็วขึ้นแบบเดียวกัน
-- สิทธิ์เหมือนเดิมทุกข้อ เปลี่ยนแค่วิธีเรียก · ตรวจซ้ำใน tests/db/rlsPerformance.test.js · storage_can_write(bucket_id) ขึ้นกับแถวจึงคงเดิม

alter policy driver_day_requests_select on public.driver_day_requests
  using (((select public.my_role()) IS NOT NULL));
alter policy driver_day_status_select on public.driver_day_status
  using (((select public.my_role()) IS NOT NULL));
alter policy driver_rosters_select on public.driver_rosters
  using (((select public.my_role()) IS NOT NULL));
alter policy driver_unavailability_select on public.driver_unavailability
  using (((select public.my_role()) IS NOT NULL));
alter policy driver_unavailability_write on public.driver_unavailability
  using ((select public.is_role(VARIADIC ARRAY['planner'::text, 'readiness'::text, 'admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['planner'::text, 'readiness'::text, 'admin'::text])));
alter policy drivers_select on public.drivers
  using (((select public.my_role()) IS NOT NULL));
alter policy drivers_write on public.drivers
  using ((select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text])));
alter policy heads_select on public.heads
  using (((select public.my_role()) IS NOT NULL));
alter policy heads_write on public.heads
  using ((select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text])));
alter policy invoice_request_items_select on public.invoice_request_items
  using (((select public.my_role()) IS NOT NULL));
alter policy invoice_requests_select on public.invoice_requests
  using (((select public.my_role()) IS NOT NULL));
alter policy job_lines_select on public.job_lines
  using (((select public.my_role()) IS NOT NULL));
alter policy job_lines_write on public.job_lines
  using (((select public.is_role(VARIADIC ARRAY['sale'::text, 'admin'::text])) AND (EXISTS ( SELECT 1
   FROM jobs j
  WHERE ((j.id = job_lines.job_id) AND (j.status = 'draft'::text))))))
  with check (((select public.is_role(VARIADIC ARRAY['sale'::text, 'admin'::text])) AND (EXISTS ( SELECT 1
   FROM jobs j
  WHERE ((j.id = job_lines.job_id) AND (j.status = 'draft'::text))))));
alter policy job_status_logs_select on public.job_status_logs
  using (((select public.my_role()) IS NOT NULL));
alter policy job_weights_select on public.job_weights
  using (((select public.my_role()) IS NOT NULL));
alter policy jobs_select on public.jobs
  using (((select public.my_role()) IS NOT NULL));
alter policy kola_plan_rounds_select on public.kola_plan_rounds
  using (((select public.my_role()) IS NOT NULL));
alter policy lookups_delete on public.lookups
  using ((select public.is_role(VARIADIC ARRAY['admin'::text])));
alter policy lookups_insert on public.lookups
  with check ((select public.is_role(VARIADIC ARRAY['admin'::text])));
alter policy lookups_select on public.lookups
  using (((select public.my_role()) IS NOT NULL));
alter policy lookups_update on public.lookups
  using ((select public.is_role(VARIADIC ARRAY['admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['admin'::text])));
alter policy office_batches_select on public.office_batches
  using (((select public.my_role()) IS NOT NULL));
alter policy partner_payees_select on public.partner_payees
  using ((select public.is_role(VARIADIC ARRAY['admin'::text, 'planner'::text, 'readiness'::text, 'account'::text])));
alter policy partner_payees_write on public.partner_payees
  using ((select public.is_role(VARIADIC ARRAY['admin'::text, 'readiness'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['admin'::text, 'readiness'::text])));
alter policy plan_days_select on public.plan_days
  using (((select public.my_role()) IS NOT NULL));
alter policy profiles_select on public.profiles
  using ((((id = (select auth.uid())) AND active) OR (select public.is_role(VARIADIC ARRAY['admin'::text]))));
alter policy readiness_items_select on public.readiness_items
  using (((select public.my_role()) IS NOT NULL));
alter policy readiness_rounds_select on public.readiness_rounds
  using (((select public.my_role()) IS NOT NULL));
alter policy revenue_profile_lines_select on public.revenue_profile_lines
  using (((select public.my_role()) IS NOT NULL));
alter policy revenue_profile_lines_write on public.revenue_profile_lines
  using ((select public.is_role(VARIADIC ARRAY['sale'::text, 'account'::text, 'admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['sale'::text, 'account'::text, 'admin'::text])));
alter policy revenue_profiles_select on public.revenue_profiles
  using (((select public.my_role()) IS NOT NULL));
alter policy revenue_profiles_write on public.revenue_profiles
  using ((select public.is_role(VARIADIC ARRAY['sale'::text, 'account'::text, 'admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['sale'::text, 'account'::text, 'admin'::text])));
alter policy trailers_select on public.trailers
  using (((select public.my_role()) IS NOT NULL));
alter policy trailers_write on public.trailers
  using ((select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text])))
  with check ((select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text])));
alter policy ttn_files_read on storage.objects
  using (((bucket_id = ANY (ARRAY['quotes'::text, 'invoices'::text, 'exports'::text])) AND ((select public.my_role()) IS NOT NULL)));
alter policy ttn_site_photos_insert on storage.objects
  with check (((bucket_id = 'site-photos'::text) AND (select public.is_role(VARIADIC ARRAY['readiness'::text, 'admin'::text]))));
alter policy ttn_site_photos_read on storage.objects
  using (((bucket_id = 'site-photos'::text) AND ((select public.my_role()) IS NOT NULL)));
