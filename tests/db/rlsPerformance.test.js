import { describe, it, expect } from 'vitest';
import { sql } from './helpers.js';

// ความเร็ว: กฎ RLS ต้องเรียก my_role() / is_role() / auth.uid() ผ่าน (select ...) ให้ Postgres คิดครั้งเดียวต่อคำสั่ง
// ถ้าเรียกตรง ๆ จะคิดซ้ำทุกแถว (ฟังก์ชัน security definer ถูก inline ไม่ได้) — วัดจริง 14 ธ.ค. 69:
// partner_payees 194 แถว 66 ms → 0.7 ms · drivers + หัว + หาง 61 ms → 1.9 ms · ดู supabase/migrations/2026121406_rls_initplan.sql
const PER_ROW = /(?<!SELECT )(?<!SELECT public\.)(?<!SELECT auth\.)\b(my_role|is_role|uid)\(/;

describe('RLS policies evaluate role checks once per query', () => {
  it('no policy calls my_role / is_role / auth.uid() per row', async () => {
    const rows = await sql(`select schemaname || '.' || tablename || ' ' || policyname as name,
                                   coalesce(qual, '') || ' ' || coalesce(with_check, '') as expr
                              from pg_policies where schemaname in ('public', 'storage')`);
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((r) => PER_ROW.test(r.expr)).map((r) => r.name)).toEqual([]);
  });
});
