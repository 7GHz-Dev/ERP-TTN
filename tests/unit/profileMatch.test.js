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

describe('Shipper / PIC / ช่วงวันที่มีผล', () => {
  const kjob = { ...job, pic: 'Zunii Mehar', effective_date: '2026-12-10', source_data: { shipper: 'M.A MOTORS CO.,LTD' } };
  const p = (over) => ({ id: over.id || 'x', customer: 'KOLA SHIPPING', ...base, ...over });

  it('blank Shipper / PIC / dates = any · filled = must match (case and spaces ignored)', () => {
    expect(profileWhyNot(kjob, p({}))).toEqual([]);
    expect(profileWhyNot(kjob, p({ shipper: ' m.a motors co.,ltd ', pic: 'ZUNII MEHAR' }))).toEqual([]);
    expect(profileWhyNot(kjob, p({ shipper: 'OTHER', pic: 'OTHER' }))).toEqual(['Shipper', 'PIC']);
    expect(profileWhyNot({ ...kjob, source_data: { customer_raw: 'M.A MOTORS CO.,LTD' } }, p({ shipper: 'M.A MOTORS CO.,LTD' }))).toEqual([]);
  });

  it('the job Effective date must fall in the range (first and last day included)', () => {
    expect(profileWhyNot(kjob, p({ valid_from: '2026-12-10', valid_to: '2026-12-10' }))).toEqual([]);
    expect(profileWhyNot(kjob, p({ valid_from: '2026-12-01' }))).toEqual([]);
    expect(profileWhyNot(kjob, p({ valid_to: '2026-12-09' }))).toEqual(['ช่วงวันที่มีผล']);
    expect(profileWhyNot(kjob, p({ valid_from: '2026-12-11' }))).toEqual(['ช่วงวันที่มีผล']);
    expect(profileWhyNot({ ...kjob, effective_date: null }, p({ valid_from: '2026-12-01' }))).toEqual(['ช่วงวันที่มีผล']);
  });

  it('the most specific matching profile wins: customer > Shipper > PIC > dated', () => {
    const list = [
      p({ id: 'all', customer: null }), p({ id: 'cust' }), p({ id: 'dated', valid_from: '2026-12-01' }),
      p({ id: 'pic', pic: 'zunii mehar' }), p({ id: 'ship', shipper: 'M.A MOTORS CO.,LTD' }),
      p({ id: 'ship-dec', shipper: 'M.A MOTORS CO.,LTD', valid_from: '2026-12-01', valid_to: '2026-12-31' }),
      p({ id: 'ship-jan', shipper: 'M.A MOTORS CO.,LTD', valid_from: '2027-01-01' }),
    ];
    expect(matchProfile(kjob, list).id).toBe('ship-dec');
    expect(matchProfile({ ...kjob, effective_date: '2027-01-05' }, list).id).toBe('ship-jan');
    expect(matchProfile({ ...kjob, source_data: {} }, list).id).toBe('pic');
    expect(matchProfile({ ...kjob, source_data: {}, pic: '' }, list).id).toBe('dated');
    expect(matchProfile({ ...kjob, customer: 'OTHER', source_data: {}, pic: '' }, list).id).toBe('all');
  });
});
