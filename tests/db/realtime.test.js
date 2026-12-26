import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { sql } from './helpers.js';

// หน้าเว็บฟังตารางที่ไม่ได้อยู่ใน supabase_realtime แม้ตารางเดียว → ทั้งช่องไม่ได้รับอะไรเลย และไม่มี error ให้เห็น
// (เคยเกิดกับ Transport plan: partner_payees ทำให้น้ำหนักจริง / สถานะ พขร. ไม่ขึ้นสด 16–26 ธ.ค. 69)
const files = readdirSync('public/js', { recursive: true }).filter((f) => f.endsWith('.js'));
const listened = files.flatMap((f) => {
  const text = readFileSync(`public/js/${f}`, 'utf8');
  if (!text.includes('postgres_changes')) return [];
  const direct = [...text.matchAll(/postgres_changes[^)]*?table: '(\w+)'/g)].map((m) => m[1]);
  const loops = [...text.matchAll(/for \(const table of \[([^\]]+)\]/g)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((x) => x[1]));
  return [...direct, ...loops].map((table) => `${f.replace(/\\/g, '/')} → ${table}`);
});

describe('live updates', () => {
  it('every table a page listens to is published', async () => {
    expect(listened.length).toBeGreaterThan(20);
    const rows = await sql(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'`);
    const published = new Set(rows.map((r) => r.tablename));
    expect(listened.filter((x) => !published.has(x.split(' → ')[1]))).toEqual([]);
  });
});
