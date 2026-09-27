import { describe, expect, it } from 'vitest';
import { getSellerFeeStatus } from '../../../src/costs/services/seller-fee-status.js';
import type { Db } from '../../../src/shared/db.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';

describe('getSellerFeeStatus（004 T049）', () => {
  it('按租户、店铺查今天已生效的店铺默认行；有则 configured = true', async () => {
    const calls: unknown[] = [];
    const fake = (n: number) =>
      ({
        sellerFeeConfig: {
          count: async (args: unknown) => {
            calls.push(args);
            return n;
          },
        },
      }) as unknown as Db;
    const now = new Date('2026-09-27T20:00:00Z'); // 上海时间已是 9 月 28 日
    expect(await getSellerFeeStatus({ db: fake(1) }, tenantScope('t1'), 's1', now)).toEqual({ configured: true });
    expect(await getSellerFeeStatus({ db: fake(0) }, tenantScope('t1'), 's1', now)).toEqual({ configured: false });
    expect(calls[0]).toEqual({ where: { tenantId: 't1', storeId: 's1', productId: null, effectiveFrom: { lte: new Date('2026-09-28T00:00:00Z') } } });
  });
});
