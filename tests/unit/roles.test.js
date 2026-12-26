import { describe, it, expect } from 'vitest';
import { hasRole, homeFor, canOpen, PAGE_ROLES, ROLE_LABEL, ALL_ROLES } from '../../public/js/lib/roles.js';

// กฎเดียวกับ public.is_role ในฐานข้อมูล (2026121302_fleet_roles_weight.sql)
describe('hasRole', () => {
  it('Fleet Manager passes every check that names Senior Fleet or Fleet Officer', () => {
    expect(hasRole('manager', 'planner', 'admin')).toBe(true);
    expect(hasRole('manager', 'readiness', 'admin')).toBe(true);
    expect(hasRole('manager', 'admin', 'planner', 'readiness')).toBe(true);
  });
  it('Fleet Manager does not gain Sale, account or admin-only rights', () => {
    expect(hasRole('manager', 'sale')).toBe(false);
    expect(hasRole('manager', 'account', 'admin')).toBe(false);
    expect(hasRole('manager', 'admin')).toBe(false);
  });
  it('Sale KOLA still passes Sale checks; the two Fleet roles stay apart', () => {
    expect(hasRole('sale_kola', 'sale')).toBe(true);
    expect(hasRole('readiness', 'planner', 'admin')).toBe(false);
    expect(hasRole('planner', 'readiness', 'admin')).toBe(false);
    expect(hasRole('planner', 'planner')).toBe(true);
  });
  it('no role means no right', () => {
    expect(hasRole(undefined, 'planner')).toBe(false);
    expect(hasRole(null, 'admin')).toBe(false);
  });
});

describe('role names and home pages', () => {
  it('the three Fleet roles have their new names', () => {
    expect(ROLE_LABEL.planner).toBe('Senior Fleet');
    expect(ROLE_LABEL.readiness).toBe('Fleet Officer');
    expect(ROLE_LABEL.manager).toBe('Fleet Manager');
    expect(ALL_ROLES).toEqual(Object.keys(ROLE_LABEL));
  });
  it('Senior Fleet and Fleet Manager start on the Transport plan; Fleet Officer on จัดการ พขร.', () => {
    for (const r of ['planner', 'manager']) expect(homeFor(r), r).toBe('/plan');
    expect(homeFor('readiness')).toBe('/fleet-data');
    expect(homeFor('account')).toBe('/account');
    expect(homeFor('sale')).toBe('/sale');
    expect(homeFor('admin')).toBe('/sale');
  });
});

// ใครเปิดหน้าไหนได้ (ผู้ใช้กำหนด 14 ธ.ค. 69 · ตาราง "บทบาทแก้อะไรได้บ้าง" ช่อง — = เปิดไม่ได้ ไม่มีในเมนู)
describe('canOpen', () => {
  const open = (role) => ['sale', 'account', 'plan', 'all-jobs', 'fleet-data', 'revenue', 'settings'].filter((p) => canOpen(role, p));
  it('follows the role table', () => {
    expect(open('admin')).toEqual(['sale', 'account', 'plan', 'all-jobs', 'fleet-data', 'revenue', 'settings']);
    expect(open('sale_kola')).toEqual(['sale', 'plan', 'revenue']);
    expect(open('sale')).toEqual(['sale', 'plan', 'revenue']);
    expect(open('account')).toEqual(['sale', 'account', 'plan', 'all-jobs', 'fleet-data', 'revenue']);
    expect(open('manager')).toEqual(['sale', 'account', 'plan', 'all-jobs', 'fleet-data', 'revenue']);
    expect(open('planner')).toEqual(['plan', 'all-jobs', 'fleet-data']);
    expect(open('readiness')).toEqual(['plan', 'all-jobs', 'fleet-data']);
  });
  it('every role can open its own home page', () => {
    for (const r of ALL_ROLES) expect(canOpen(r, homeFor(r).slice(1)), r).toBe(true);
  });
  it('unknown page or no role opens nothing', () => {
    expect(canOpen('admin', 'nope')).toBe(false);
    expect(canOpen(null, 'plan')).toBe(false);
    expect(Object.keys(PAGE_ROLES)).toEqual(['sale', 'account', 'plan', 'all-jobs', 'fleet-data', 'revenue', 'settings']);
  });
});
