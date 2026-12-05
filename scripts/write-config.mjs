// เขียน public/js/config.js จาก .env.local (เฉพาะ URL และ publishable key ซึ่งเป็นค่าสาธารณะ)
// ไม่แตะ SUPABASE_SECRET_KEY · ไม่พิมพ์ค่าออกจอ
import { need, ROOT } from './env.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const url = need('NEXT_PUBLIC_SUPABASE_URL');
const key = need('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
if (!key.startsWith('sb_publishable_')) throw new Error('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ต้องเป็น publishable key');
writeFileSync(join(ROOT, 'public', 'js', 'config.js'),
  `// ค่าสาธารณะ (publishable) สร้างโดย scripts/write-config.mjs\nexport const SUPABASE_URL = ${JSON.stringify(url)};\nexport const SUPABASE_PUBLISHABLE_KEY = ${JSON.stringify(key)};\n`);
console.log('wrote public/js/config.js');
