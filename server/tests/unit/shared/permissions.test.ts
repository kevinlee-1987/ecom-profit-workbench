import { describe, expect, it } from 'vitest';
import { ACTIONS, roleCan, type Action, type Role } from '../../../src/shared/permissions.js';

/** 与 specs/001-tenant-auth/contracts/permissions.md 逐格对照（001 T012） */
const MATRIX: Record<Action, [boolean, boolean, boolean]> = {
  'dashboard.read': [true, true, true],
  'cost.write': [true, true, false],
  'sellerFee.write': [true, true, false],
  'feeRule.write': [true, true, false],
  'rebuild.request': [true, true, false],
  'store.bind': [true, true, false],
  'store.transfer': [true, true, false],
  'store.unbind': [true, true, false],
  'store.syncSelection': [true, false, false],
  'ingest.upload': [true, true, false],
  'member.invite': [true, true, false],
  'member.remove': [true, true, false],
  'member.roleChange': [true, false, false],
  'owner.transfer': [true, false, false],
  'tenant.rename': [true, true, false],
  'tenant.delete': [true, false, false],
  'device.revokeOthers': [true, true, false],
  'aiDiagnosis.run': [true, true, true],
  'aiDiagnosis.read': [true, true, true],
  'push.configure': [true, true, false],
  'push.read': [true, true, true],
};

describe('权限矩阵（001 contracts/permissions.md）', () => {
  it('action 列表与契约一致', () => {
    expect([...ACTIONS].sort()).toEqual(Object.keys(MATRIX).sort());
  });

  for (const action of Object.keys(MATRIX) as Action[]) {
    it(action, () => {
      const roles: Role[] = ['OWNER', 'ADMIN', 'VIEWER'];
      expect(roles.map((r) => roleCan(r, action))).toEqual(MATRIX[action]);
    });
  }
});
