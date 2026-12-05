import { describe, it, expect } from 'vitest';
import { adminGuardError } from '../../api/_adminGuard.js';

const MSG = 'ต้องมี admin อย่างน้อย 1 คน';

describe('adminGuardError', () => {
  it('refuses disabling, deleting or demoting the last active admin', () => {
    const base = { callerId: 'a', activeAdminIds: ['b'] };
    expect(adminGuardError({ ...base, targetId: 'b', action: 'disable' })).toContain(MSG);
    expect(adminGuardError({ ...base, targetId: 'b', action: 'delete' })).toContain(MSG);
    expect(adminGuardError({ ...base, targetId: 'b', action: 'update', newRole: 'sale' })).toContain(MSG);
  });

  it('refuses changing your own admin account even when other admins exist', () => {
    const base = { callerId: 'a', activeAdminIds: ['a', 'b'] };
    expect(adminGuardError({ ...base, targetId: 'a', action: 'disable' })).toContain(MSG);
    expect(adminGuardError({ ...base, targetId: 'a', action: 'update', newRole: 'sale' })).toContain(MSG);
  });

  it('allows changes that keep an active admin', () => {
    const base = { callerId: 'a', activeAdminIds: ['a', 'b'] };
    expect(adminGuardError({ ...base, targetId: 'b', action: 'disable' })).toBeNull();
    expect(adminGuardError({ ...base, targetId: 'c', action: 'delete' })).toBeNull();
    expect(adminGuardError({ ...base, targetId: 'a', action: 'update', newRole: 'admin' })).toBeNull();
    expect(adminGuardError({ ...base, targetId: 'a', action: 'reset' })).toBeNull();
  });
});
