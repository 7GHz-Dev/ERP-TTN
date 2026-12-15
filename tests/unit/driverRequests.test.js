import { describe, it, expect } from 'vitest';
import { unseen, changeText, REQUEST_ROLES, offContainer, jobsFor, jobText } from '../../public/js/lib/driverRequests.js';

// การแจ้งเตือนสีแดง "ขอแก้สถานะ พขร." สำหรับ Senior Fleet / Fleet Manager / admin (js/driver-requests.js)
describe('driver change request notices', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('pops up only for requests this person has not seen yet', () => {
    expect(unseen(list, ['a', 'c']).map((r) => r.id)).toEqual(['b']);
    expect(unseen(list, [])).toHaveLength(3);
    expect(unseen([], ['a'])).toEqual([]);
  });

  it('says what changes, from the old status to the new one (ว่างงาน on a confirmed day = พร้อมรับงาน)', () => {
    expect(changeText({ from_status: 'พร้อมรับงาน', to_status: 'ลางาน' })).toBe('พร้อมรับงาน → ลางาน');
    expect(changeText({ from_status: 'ลางาน', to_status: 'ว่างงาน' })).toBe('ลางาน → พร้อมรับงาน');
  });

  it('goes to Senior Fleet, Fleet Manager and admin only', () => {
    expect(REQUEST_ROLES).toEqual(['planner', 'manager', 'admin']);
  });

  it('warns that approving takes the driver off the container when the driver already has one (from มีงาน)', () => {
    expect(changeText({ from_status: 'มีงาน', to_status: 'ซ่อมรถ' })).toBe('มีงาน → ซ่อมรถ');
    expect(offContainer({ from_status: 'มีงาน' })).toBe(true);
    expect(offContainer({ from_status: 'พร้อมรับงาน' })).toBe(false);
    expect(offContainer({ from_status: 'รอยืนยัน' })).toBe(false);
  });

  it('lists the containers of that driver on that pickup day: customer · service type (plan first) · container no.', () => {
    const jobs = [
      { driver_id: 'd1', effective_date: '2099-01-02', customer: 'TEST A', service_type: 'Import Cons', plan_service_type: null, container_no: 'TSTU1234567' },
      { driver_id: 'd1', effective_date: '2099-01-03', customer: 'TEST B', service_type: 'Export', container_no: 'X' },
      { driver_id: 'd2', effective_date: '2099-01-02', customer: 'TEST C', service_type: 'Export', container_no: 'Y' },
    ];
    expect(jobsFor({ driver_id: 'd1', day: '2099-01-02' }, jobs).map((j) => j.customer)).toEqual(['TEST A']);
    expect(jobsFor({ driver_id: 'd3', day: '2099-01-02' }, jobs)).toEqual([]);
    expect(jobText(jobs[0])).toBe('TEST A · Import Cons · ตู้ TSTU1234567');
    expect(jobText({ customer: 'TEST A', service_type: 'Import Cons', plan_service_type: 'Import Full', container_no: null }))
      .toBe('TEST A · Import Full · ตู้ –');
  });
});
