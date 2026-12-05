// Supabase client ของหน้าเว็บ (publishable key เท่านั้น)
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ttn-fleet-auth' },
});

export const DOMAIN = 'users.ttn.internal';
export const emailOf = (username) => `${String(username).trim().toLowerCase()}@${DOMAIN}`;

// เรียก RPC แล้วโยน error เป็นข้อความไทยจากฐานข้อมูล
export async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

// เรียก /api/<name> พร้อม token ของผู้ใช้
export async function api(name, body) {
  const { data: { session } } = await sb.auth.getSession();
  const r = await fetch(`/api/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify(body),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `เกิดข้อผิดพลาด (${r.status})`);
  return out;
}
