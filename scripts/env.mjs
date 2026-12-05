// โหลดค่าจาก .env.local เข้า process.env (ไม่ทับค่าที่ตั้งไว้แล้ว)
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, '.env.local');
if (existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
export const ROOT = root;
export function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`ต้องตั้งค่า ${name} ใน .env.local`);
  return v;
}
