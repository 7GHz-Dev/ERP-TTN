import { describe, it, expect } from 'vitest';
import { matchProfile, profileWhyNot } from '../../public/js/lib/profileMatch.js';

const job = { customer: 'KOLA SHIPPING', origin: 'LCH', destination: 'MSFZ', service_type: 'Import Cons', description: 'Used car' };
const base = { origin: 'LCH', destination: 'MSFZ', service_type: 'Import Cons', description: 'Used car', status: 'active' };

describe('matchProfile', () => {
  it('matches the active profile with the same conditions', () => {
    const p = { id: 'kola', customer: 'KOLA SHIPPING', ...base };
    expect(matchProfile(job, [p])).toBe(p);
  });

  it('a customer-specific profile beats an all-customer one', () => {
    const all = { id: 'all', customer: null, ...base };
    const kola = { id: 'kola', customer: 'KOLA SHIPPING', ...base };
    expect(matchProfile(job, [all, kola]).id).toBe('kola');
    expect(matchProfile({ ...job, customer: 'OTHER' }, [all, kola]).id).toBe('all');
  });

  it('ignores draft and inactive profiles', () => {
    expect(matchProfile(job, [{ customer: null, ...base, status: 'draft' }, { customer: null, ...base, status: 'inactive' }])).toBe(null);
  });

  it('no match when any condition differs', () => {
    expect(matchProfile({ ...job, description: 'Household goods' }, [{ customer: null, ...base }])).toBe(null);
  });
});

describe('profileWhyNot', () => {
  it('lists the Thai names of the fields that differ', () => {
    expect(profileWhyNot({ ...job, description: 'Household goods' }, { customer: null, ...base })).toEqual(['Description']);
    expect(profileWhyNot({ ...job, customer: 'OTHER', origin: 'BKK' }, { customer: 'KOLA SHIPPING', ...base })).toEqual(['ลูกค้า', 'ต้นทาง']);
    expect(profileWhyNot(job, { customer: null, ...base })).toEqual([]);
  });
});
