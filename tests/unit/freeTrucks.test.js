import { describe, it, expect } from 'vitest';
import { freeCompanyDrivers, busyReason } from '../../public/js/lib/freeTrucks.js';

const company = Array.from({ length: 10 }, (_, i) => ({
  id: 'C' + String(i + 1).padStart(2, '0'), kind: 'company', employment: 'employed', active: true,
}));
const ids = (list) => list.map((d) => d.id);
const ctx = (over = {}) => ({ drivers: company, pickups: [], unavailability: [], notReady: [], ...over });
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

  it('leave covers only its own dates', () => {
    const c = ctx({ unavailability: [{ driver_id: 'C03', date_from: '2026-12-01', date_to: '2026-12-01' }] });
    expect(ids(freeCompanyDrivers('2026-12-01', c))).not.toContain('C03');
    expect(ids(freeCompanyDrivers('2026-12-02', c))).toContain('C03');
  });

  it('drivers answered not ready are excluded', () => {
    expect(ids(freeCompanyDrivers('2026-12-01', ctx({ notReady: ['C04'] })))).not.toContain('C04');
  });

  it('partners, resigned and inactive drivers are never counted', () => {
    const drivers = [
      ...company.slice(0, 2),
      { id: 'P01', kind: 'partner', employment: 'employed', active: true },
      { id: 'C11', kind: 'company', employment: 'resigned', active: true },
      { id: 'C12', kind: 'company', employment: 'employed', active: false },
    ];
    expect(ids(freeCompanyDrivers('2026-12-01', ctx({ drivers })))).toEqual(['C01', 'C02']);
  });
});

describe('busyReason', () => {
  it('names why a driver is not free', () => {
    const c = ctx({
      pickups: pick('2026-11-30', ['C01']),
      unavailability: [{ driver_id: 'C02', date_from: '2026-11-29', date_to: '2026-12-03' }],
      notReady: ['C03'],
    });
    expect(busyReason('C01', '2026-12-01', c)).toBe('pickup');
    expect(busyReason('C02', '2026-12-01', c)).toBe('unavailable');
    expect(busyReason('C03', '2026-12-01', c)).toBe('not_ready');
    expect(busyReason('C04', '2026-12-01', c)).toBe(null);
  });
});
