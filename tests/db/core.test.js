import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { asRole, anon, sql, idOf, cleanup } from './helpers.js';

describe('core: roles and lookups', () => {
  beforeAll(async () => {
    await sql(`insert into public.lookups (kind, label, sort) values ('place', 'TEST สถานที่', 999) on conflict do nothing`);
  });
  afterAll(cleanup);

  it('sale can read lookups but cannot insert', async () => {
    const sale = await asRole('sale');
    const { data, error } = await sale.from('lookups').select('*').eq('label', 'TEST สถานที่');
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    const ins = await sale.from('lookups').insert({ kind: 'place', label: 'TEST โดย sale', sort: 1 });
    expect(ins.error).not.toBeNull();
  });

  it('admin can insert and delete a lookup', async () => {
    const adm = await asRole('admin');
    const ins = await adm.from('lookups').insert({ kind: 'place', label: 'TEST โดย admin', sort: 1 }).select().single();
    expect(ins.error).toBeNull();
    const del = await adm.from('lookups').delete().eq('id', ins.data.id).select();
    expect(del.error).toBeNull();
    expect(del.data).toHaveLength(1);
  });

  it('inactive user cannot write', async () => {
    const adm = await asRole('admin');
    expect((await adm.rpc('my_role')).data).toBe('admin');
    await sql('update public.profiles set active = false where id = $1', [idOf('t_admin')]);
    try {
      const r = await adm.rpc('my_role');
      expect(r.error).toBeNull();
      expect(r.data).toBeNull();
      const ins = await adm.from('lookups').insert({ kind: 'place', label: 'TEST ผู้ใช้ถูกปิด', sort: 1 });
      expect(ins.error).not.toBeNull();
      const sel = await adm.from('lookups').select('*');
      expect(sel.data ?? []).toHaveLength(0);
    } finally {
      await sql('update public.profiles set active = true where id = $1', [idOf('t_admin')]);
    }
  });

  it('a user reads only their own profile; admin reads all', async () => {
    const sale = await asRole('sale');
    const adm = await asRole('admin');
    const own = await sale.from('profiles').select('id');
    expect(own.data.map((p) => p.id)).toEqual([idOf('t_sale')]);
    const all = await adm.from('profiles').select('id');
    expect(all.data.length).toBeGreaterThanOrEqual(2);
    const upd = await sale.from('profiles').update({ role: 'admin' }).eq('id', idOf('t_sale')).select();
    expect(upd.data ?? []).toHaveLength(0);
    const [p] = await sql('select role from public.profiles where id = $1', [idOf('t_sale')]);
    expect(p.role).toBe('sale');
  });

  it('anon cannot read lookups', async () => {
    const { data } = await anon().from('lookups').select('*');
    expect(data ?? []).toHaveLength(0);
  });
});
