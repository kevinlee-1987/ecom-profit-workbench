import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { productWriter } from '../../../src/ingest/writers.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { productCsv, TEST_PRODUCT_SPEC } from '../../fixtures/ingest/test-product-spec.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

async function env4(): Promise<TestEnv> {
  const env = await makeEnv();
  env.deps.registry.registerSpec(TEST_PRODUCT_SPEC);
  env.deps.registry.registerWriter('PRODUCT', productWriter);
  return env;
}

async function ingest(env: TestEnv, content: Buffer) {
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { kind: 'PRODUCT' }), file(content));
  if (r.status === 'DUPLICATE') return r.status;
  return processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId });
}

const products = (env: TestEnv) =>
  env.deps.db.productDaily.findMany({ where: { tenantId: env.tenantId, storeId: env.storeId }, orderBy: [{ productId: 'asc' }, { bizDate: 'asc' }] });

describe('商品数据入库（003 US4）', () => {
  it('US4-1：每个商品每天一条记录，重复上传不产生重复，较新导出覆盖；事件 kind 为 PRODUCT', async () => {
    const env = await env4();
    const day1 = productCsv('2026-09-20 08:00:00', ['P1,2026-09-18,100,8,6,7,"1,050.00"', 'P1,2026-09-19,120,9,8,8,1200', 'P2,2026-09-19,30,1,1,1,9.9']);
    expect(await ingest(env, day1)).toBe('SUCCEEDED');
    expect(await ingest(env, day1)).toBe('DUPLICATE');
    expect(await ingest(env, productCsv('2026-09-21 08:00:00', ['P1,2026-09-19,125,9,8,8,1200']))).toBe('SUCCEEDED');
    const rows = await products(env);
    expect(rows.map((r) => [r.productId, r.bizDate.toISOString().slice(0, 10), r.visitors, r.paidUnits, r.paidAmount.toFixed(2)])).toEqual([
      ['P1', '2026-09-18', 100, 7, '1050.00'],
      ['P1', '2026-09-19', 125, 8, '1200.00'],
      ['P2', '2026-09-19', 30, 1, '9.90'],
    ]);
    expect(env.published.at(-1)?.payload).toMatchObject({ kind: 'PRODUCT', dateFrom: '2026-09-19', dateTo: '2026-09-19' });
  });

  it('计数为负数的行记为行级错误', async () => {
    const env = await env4();
    const lines = Array.from({ length: 200 }, (_, i) => `P${i},2026-09-19,10,1,1,1,10`);
    lines[0] = 'P0,2026-09-19,-1,1,1,1,10';
    expect(await ingest(env, productCsv('2026-09-20 08:00:00', lines))).toBe('PARTIAL');
    expect(await products(env)).toHaveLength(199);
  });

  it('跨租户：商品写入器不会覆盖其他租户同店铺号的记录', async () => {
    const env = await env4();
    await env.deps.db.productDaily.create({
      data: {
        tenantId: 'someone-else', storeId: env.storeId, platform: 'PDD', productId: 'P1', bizDate: new Date('2026-09-19'),
        visitors: 1, orderBuyers: 1, paidBuyers: 1, paidUnits: 1, paidAmount: '1', sourceBatchId: 'x', sourceExportedAt: new Date('2020-01-01'), ruleVersion: 'x',
      },
    });
    expect(await ingest(env, productCsv('2026-09-20 08:00:00', ['P1,2026-09-19,999,9,9,9,999']))).toBe('SUCCEEDED');
    expect((await env.deps.db.productDaily.findFirst({ where: { tenantId: 'someone-else' , storeId: env.storeId} }))?.visitors).toBe(1);
    expect(await products(env)).toHaveLength(0);
  });
});
