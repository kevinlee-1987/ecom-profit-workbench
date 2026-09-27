import { afterAll, describe, expect, it } from 'vitest';
import { listMissing } from '../../../src/costs/services/missing.service.js';
import { buildTemplate } from '../../../src/costs/services/template.service.js';
import { readXlsxSheet } from '../../../src/ingest/core/readers.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, makeCostEnv, saveTemp } from './helpers.js';

afterAll(closeShared);

describe('补录缺成本的商品（004 US3）', () => {
  it('US3-1：清单按成交额从高到低；US3-2：导出的模板只包含这些 SKU', async () => {
    const env = await makeCostEnv();
    env.missing = Array.from({ length: 14 }, (_, i) => ({
      productId: `P${i % 3}`,
      skuId: `K${i}`,
      merchantCode: i % 2 ? `MC-${i}` : null,
      productName: `商品${i}`,
      skuSpec: null,
      orderCount: i + 1,
      income: `${(i * 37) % 100}.5`,
    }));
    const { items } = await listMissing(env.deps, env.actor.scope, env.stores[0]);
    expect(items).toHaveLength(14);
    const incomes = items.map((m) => Number(m.income));
    expect([...incomes].sort((a, b) => b - a)).toEqual(incomes);

    const path = await saveTemp(await buildTemplate(env.deps, env.actor.scope, env.stores[0], 'missing'));
    const sku = await readXlsxSheet(path, '按 SKU');
    expect(sku?.slice(1).map((r) => r[3]).sort()).toEqual(env.missing.map((m) => m.skuId).sort());
    expect(await readXlsxSheet(path, '按商品')).toEqual([['商品名称', '商品ID', '单件成本', '生效日期']]);
  });

  it('参数与隔离：非法日期 400；其他租户的店铺 404；source 只能是 all 或 missing', async () => {
    const a = await makeCostEnv();
    const b = await makeCostEnv();
    await expect(listMissing(a.deps, a.actor.scope, a.stores[0], '2026/09/01')).rejects.toMatchObject({ status: 400 });
    await expect(listMissing(b.deps, tenantScope(b.tenantId), a.stores[0])).rejects.toMatchObject({ status: 404 });
    await expect(buildTemplate(a.deps, a.actor.scope, a.stores[0], 'everything')).rejects.toMatchObject({ status: 400 });
  });
});
