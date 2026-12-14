import { describe, it, expect } from 'vitest';
import { unseen, changeText, REQUEST_ROLES } from '../../public/js/lib/driverRequests.js';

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
});
