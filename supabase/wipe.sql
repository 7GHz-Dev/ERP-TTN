-- ล้าง schema public ทั้งหมดแล้วสร้างใหม่พร้อมสิทธิ์มาตรฐานของ Supabase
-- รันผ่าน scripts/wipe.mjs เท่านั้น (ตรวจว่ามีสำรองข้อมูลก่อน)
drop schema if exists public cascade;
create schema public;
alter schema public owner to postgres;
grant usage on schema public to postgres, anon, authenticated, service_role;
grant create on schema public to postgres, service_role;
alter default privileges in schema public grant all on tables to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to postgres, anon, authenticated, service_role;
