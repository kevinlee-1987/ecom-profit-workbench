import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { parseFeeRule } from '../../../src/profit/core/schemas.js';
import { onIngestCompleted } from '../../../src/profit/jobs/events.js';
import { platform, registerTestPlatform } from '../../../src/platforms/index.js';
import type { InMemoryStoreBindingLookup } from '../../../src/shared/tenancy/store-lookup.js';
import { closeShared, drain, ingestEvent, makeProfitEnv, profits, seedSellerFee, seedOrders, type ProfitEnv } from './helpers.js';

afterAll(closeShared);

// 测试平台：店铺类型 A、B；技术服务费默认 1%
registerTestPlatform({
  ...platform('PDD'),
  platform: 'TESTFEE',
  label: '费率测试平台',
  shopTypes: [
    { value: 'A', label: '甲' },
    { value: 'B', label: '乙' },
  ],
  profit: () => ({
    feeDefaults: [
      parseFeeRule({ id: 'testfee-default:TECH_SERVICE', origin: 'DEFAULT', platform: 'TESTFEE', feeKind: 'TECH_SERVICE', method: 'RATE_OF_INCOME', value: '0.01', effectiveFrom: '2020-01-01T00:00:00+08:00', calibrated: false }),
    ],
    refundableFeeKinds: ['TECH_SERVICE'],
    mapBillType: platform('PDD').profit(null).mapBillType,
  }),
});

const D = '2026-09-10';

/** 加一家测试平台的店，返回店铺 ID（随机，避免和以前的测试数据撞） */
async function addStore(env: ProfitEnv, shopType: string): Promise<string> {
  const storeId = `s${shopType}${randomUUID().replaceAll('-', '').slice(0, 10)}`;
  (env.deps.stores as InMemoryStoreBindingLookup).add({ storeId, tenantId: env.tenantId, platform: 'TESTFEE', shopType, platformStoreId: storeId, status: 'ACTIVE', syncEnabled: true });
  await seedSellerFee(env, '0', '0', '1', storeId);
  await seedOrders(env, [{ orderNo: `${storeId}-O1`, date: D, income: '100', storeId, platform: 'TESTFEE' }]);
  return storeId;
}

async function override(env: ProfitEnv, r: { platform: string; shopType?: string | null; storeId?: string | null; value: string }): Promise<void> {
  await env.deps.db.feeRule.create({
    data: { tenantId: env.tenantId, platform: r.platform, shopType: r.shopType ?? null, storeId: r.storeId ?? null, feeKind: 'TECH_SERVICE', method: 'RATE_OF_INCOME', value: r.value, effectiveFrom: new Date('2021-01-01T00:00:00Z'), createdBy: 'test' },
  });
}

/** 这家店那笔订单的技术服务费（预估） */
async function techFee(env: ProfitEnv, storeId: string): Promise<string | undefined> {
  await onIngestCompleted(env.deps, ingestEvent(env, 'ORDER', D, D, storeId), `e-${storeId}-${Date.now()}`);
  await drain(env);
  const [p] = await profits(env, storeId);
  return p?.components.find((c) => c.feeKind === 'TECH_SERVICE' && c.basis === 'ESTIMATED')?.amount.toFixed(2);
}

/** 009 T009：费率覆盖按平台和店铺类型匹配 */
describe('费率覆盖按平台', () => {
  it('拼多多的全租户覆盖不影响其他平台的店（修复：读取覆盖时要按平台过滤）', async () => {
    const env = await makeProfitEnv();
    const sA1 = await addStore(env, 'A');
    await override(env, { platform: 'PDD', value: '0.05' });
    expect(await techFee(env, sA1)).toBe('-1.00');
  });

  it('按店铺类型覆盖只影响这个类型；优先级：店铺 > 店铺类型 > 平台 > 默认值', async () => {
    const env = await makeProfitEnv();
    const sA2 = await addStore(env, 'A');
    const sB2 = await addStore(env, 'B');
    const sB3 = await addStore(env, 'B');
    await override(env, { platform: 'TESTFEE', value: '0.02' });
    await override(env, { platform: 'TESTFEE', shopType: 'B', value: '0.03' });
    await override(env, { platform: 'TESTFEE', shopType: 'B', storeId: sB3, value: '0.04' });
    expect(await techFee(env, sA2)).toBe('-2.00');
    expect(await techFee(env, sB2)).toBe('-3.00');
    expect(await techFee(env, sB3)).toBe('-4.00');
  });
});
