import { describe, it, expect } from 'vitest';
import { freeCompanyDrivers, busyReason, readyCompanyDrivers } from '../../public/js/lib/freeTrucks.js';

const company = Array.from({ length: 10 }, (_, i) => ({
  id: 'C' + String(i + 1).padStart(2, '0'), kind: 'company', employment: 'employed', active: true,
}));
const ids = (list) => list.map((d) => d.id);
const ctx = (over = {}) => ({ drivers: company, pickups: [], off: [], ...over });
const pick = (date, list) => list.map((driver_id) => ({ driver_id, date }));

const A = ['C01', 'C02', 'C03', 'C04', 'C06', 'C08', 'C10'];
const B = ['C05', 'C07', 'C09'];

describe('freeCompanyDrivers', () => {
  it('a pickup blocks the next day and frees the truck two days later', () => {
    const c = ctx({ pickups: pick('2026-11-02', A) });
    expect(freeCompanyDrivers('2026-11-03', c)).toHaveLength(3);
    expect(freeCompanyDrivers('2026-11-04', c)).toHaveLength(10);
  });

  it("owner's example: 10 trucks, 7 then 3 pickups, all re-confirmed", () => {
    const c = ctx({ pickups: [...pick('2026-11-02', A), ...pick('2026-11-03', B)] });
    expect(freeCompanyDrivers('2026-11-04', c)).toHaveLength(7);
    const c2 = ctx({ pickups: [...c.pickups, ...pick('2026-11-04', A)] });
    expect(freeCompanyDrivers('2026-11-04', c2)).toHaveLength(0);
    expect(ids(freeCompanyDrivers('2026-11-05', c2))).toEqual(B);
    const c3 = ctx({ pickups: [...c2.pickups, ...pick('2026-11-05', ['C05'])] });
    expect(freeCompanyDrivers('2026-11-05', c3)).toHaveLength(2);
  });

  it('a truck left idle stays free on later days', () => {
    const c = ctx({ pickups: pick('2026-11-02', ['C01']) });
    expect(ids(freeCompanyDrivers('2026-11-09', c))).toContain('C01');
  });

  it('works across a month boundary', () => {
    const c = ctx({ pickups: pick('2026-11-30', ['C01']) });
    expect(ids(freeCompanyDrivers('2026-12-01', c))).not.toContain('C01');
    expect(ids(freeCompanyDrivers('2026-12-02', c))).toContain('C01');
  });

  it('a confirmed pickup tomorrow makes the truck unavailable today', () => {
    const c = ctx({ pickups: pick('2026-12-02', ['C02']) });
    expect(ids(freeCompanyDrivers('2026-12-01', c))).not.toContain('C02');
  });

  it('leave covers only its own day (Fleet Officer sets ลางาน / ซ่อมรถ per day)', () => {
    const c = ctx({ off: [{ driver_id: 'C03', day: '2026-12-01', status: 'ลางาน' }] });
    expect(ids(freeCompanyDrivers('2026-12-01', c))).not.toContain('C03');
    expect(ids(freeCompanyDrivers('2026-12-02', c))).toContain('C03');
  });

  it('partners, resigned, suspended and inactive drivers are never counted', () => {
    const drivers = [
      ...company.slice(0, 2),
      { id: 'P01', kind: 'partner', employment: 'employed', active: true },
      { id: 'C11', kind: 'company', employment: 'resigned', active: true },
      { id: 'C12', kind: 'company', employment: 'employed', active: false },
      { id: 'C13', kind: 'company', employment: 'suspended', active: true },
      { id: 'C14', kind: 'company', employment: 'temporary', active: true },
    ];
    expect(ids(freeCompanyDrivers('2026-12-01', ctx({ drivers })))).toEqual(['C01', 'C02', 'C14']);
  });
});

describe('busyReason', () => {
  it('names why a driver is not free', () => {
    const c = ctx({
      pickups: pick('2026-11-30', ['C01']),
      off: [{ driver_id: 'C02', day: '2026-12-01', status: 'ซ่อมรถ' }],
    });
    expect(busyReason('C01', '2026-12-01', c)).toBe('pickup');
    expect(busyReason('C02', '2026-12-01', c)).toBe('off');
    expect(busyReason('C04', '2026-12-01', c)).toBe(null);
  });
});

describe('ว่างงาน set by the Fleet Officer', () => {
  it('does not block the driver', () => {
    const c = ctx({ off: [{ driver_id: 'C02', day: '2026-12-01', status: 'ว่างงาน' }] });
    expect(busyReason('C02', '2026-12-01', c)).toBe(null);
  });
});

describe('รอยืนยัน set by the Fleet Officer', () => {
  it('blocks the driver like leave', () => {
    const c = ctx({ off: [{ driver_id: 'C02', day: '2026-12-01', status: 'รอยืนยัน' }] });
    expect(busyReason('C02', '2026-12-01', c)).toBe('off');
  });
});

describe('readyCompanyDrivers (company drivers the plan may use)', () => {
  it('is empty before the Fleet Officer sends the roster for that day', () => {
    expect(readyCompanyDrivers('2026-12-01', ctx({ rosters: new Set(['2026-12-02']) }))).toEqual([]);
    expect(readyCompanyDrivers('2026-12-01', ctx())).toEqual([]);
  });

  it('after sending, leave, repair and trips are excluded', () => {
    const c = ctx({
      rosters: new Set(['2026-12-01']),
      pickups: pick('2026-11-30', ['C01']),
      off: [{ driver_id: 'C02', day: '2026-12-01', status: 'ลางาน' }, { driver_id: 'C03', day: '2026-12-01', status: 'ซ่อมรถ' }],
    });
    expect(ids(readyCompanyDrivers('2026-12-01', c))).toEqual(['C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10']);
  });
});
