import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asRole, anon, cleanup } from './helpers.js';

const pdf = () => new Blob(['%PDF-1.4 test'], { type: 'application/pdf' });
const name = () => `TEST-${randomUUID()}/file.pdf`;

describe('storage buckets', () => {
  afterAll(cleanup);

  it('sale uploads quotes but not invoices', async () => {
    const sale = await asRole('sale');
    const q = await sale.storage.from('quotes').upload(name(), pdf());
    expect(q.error).toBeNull();
    const i = await sale.storage.from('invoices').upload(name(), pdf());
    expect(i.error).not.toBeNull();
  });

  it('account uploads an invoice; planner can sign it; anon cannot read it', async () => {
    const acc = await asRole('account');
    const path = name();
    expect((await acc.storage.from('invoices').upload(path, pdf())).error).toBeNull();
    const ex = await acc.storage.from('exports').upload(`TEST-${randomUUID()}.xlsx`, new Blob(['x']));
    expect(ex.error).toBeNull();
    const pl = await asRole('planner');
    const s = await pl.storage.from('invoices').createSignedUrl(path, 60);
    expect(s.error).toBeNull();
    expect(s.data.signedUrl).toMatch(/^https:/);
    const a = await anon().storage.from('invoices').createSignedUrl(path, 60);
    expect(a.error).not.toBeNull();
    const d = await anon().storage.from('invoices').download(path);
    expect(d.error).not.toBeNull();
  });
});
