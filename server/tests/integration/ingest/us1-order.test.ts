import { afterAll, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { orderWriter } from '../../../src/ingest/writers.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { ORDER_HEADER, orderCsv, orderLine, TEST_ORDER_SPEC } from '../../fixtures/ingest/test-order-spec.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

async function orderEnv(): Promise<TestEnv> {
  const env = await makeEnv();
  env.deps.registry.registerSpec(TEST_ORDER_SPEC);
  env.deps.registry.registerWriter('ORDER', orderWriter);
  return env;
}

async function ingest(env: TestEnv, content: Buffer): Promise<string> {
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env), file(content));
  if (r.status === 'DUPLICATE') return r.batchId;
  expect(await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId })).toMatch(/SUCCEEDED|PARTIAL/);
  return r.batchId;
}

const orders = (env: TestEnv) =>
  env.deps.db.order.findMany({
    where: { tenantId: env.tenantId, storeId: env.storeId },
    orderBy: [{ orderNo: 'asc' }, { lineNo: 'asc' }],
    select: { orderNo: true, lineNo: true, rawStatus: true, refundType: true, refundAmount: true, sellerIncome: true, refundStatusUnrecognized: true, sourceBatchId: true, bizDate: true },
  });

describe('订单报表入库（003 US1）', () => {
  it('US1-1：订单结构化入库，字段满足 005 A1，发出 ORDER 完成事件', async () => {
    const env = await orderEnv();
    await ingest(env, orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1' }), orderLine({ no: 'O2', income: '(12.30)' })]));
    const rows = await env.deps.db.order.findMany({ where: { tenantId: env.tenantId }, orderBy: { orderNo: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ orderNo: 'O1', productId: 'P1', skuId: 'K1', merchantCode: 'MC-1', quantity: 1, province: '浙江省', platform: 'PDD' });
    expect(rows[0]?.sellerIncome.toFixed(2)).toBe('39.90');
    expect(rows[1]?.sellerIncome.toFixed(2)).toBe('-12.30');
    expect(rows[0]?.bizDate.toISOString().slice(0, 10)).toBe('2026-09-19');
    expect(env.published.at(-1)?.payload).toMatchObject({ kind: 'ORDER', dateFrom: '2026-09-19', dateTo: '2026-09-19' });
  });

  it('US1-2：同一份报表上传两次，订单不变、不重复', async () => {
    const env = await orderEnv();
    const content = orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1' })]);
    const first = await ingest(env, content);
    const second = await ingest(env, content);
    expect(second).toBe(first);
    expect(await orders(env)).toHaveLength(1);
  });

  it('US1-3：后一份报表中订单变为退款成功（仅退款）→ 更新为最新状态，事件包含该订单所在日期', async () => {
    const env = await orderEnv();
    await ingest(env, orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1', status: '已发货', shipped: '2026-09-19 18:00:00' })]));
    await ingest(env, orderCsv('2026-09-22 08:00:00', [orderLine({ no: 'O1', status: '已发货', shipped: '2026-09-19 18:00:00', refund: '仅退款', refundAmount: '39.90' })]));
    const [o] = await orders(env);
    expect(o).toMatchObject({ refundType: 'REFUND_ONLY', refundStatusUnrecognized: false });
    expect(o?.refundAmount?.toFixed(2)).toBe('39.90');
    expect(env.published.at(-1)?.payload).toMatchObject({ dateFrom: '2026-09-19', dateTo: '2026-09-19' });
  });

  it('US1-4：退款申请中不填退款类型；退款撤销后退款信息被清空', async () => {
    const env = await orderEnv();
    await ingest(env, orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1', refund: '退款中', refundAmount: '39.90' })]));
    expect((await orders(env))[0]).toMatchObject({ refundType: null, refundAmount: null });
    await ingest(env, orderCsv('2026-09-21 08:00:00', [orderLine({ no: 'O1', refund: '仅退款', refundAmount: '39.90' })]));
    expect((await orders(env))[0]?.refundType).toBe('REFUND_ONLY');
    await ingest(env, orderCsv('2026-09-22 08:00:00', [orderLine({ no: 'O1', refund: '已撤销' })]));
    expect((await orders(env))[0]).toMatchObject({ refundType: null, refundAmount: null });
  });

  it('SC-005：重复上传 5 次、乱序上传重叠报表，结果与只按时间顺序上传一次一致', async () => {
    const env = await orderEnv();
    const older = orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1', status: '待发货' }), orderLine({ no: 'O2', status: '待发货' })]);
    const newer = orderCsv('2026-09-22 08:00:00', [orderLine({ no: 'O1', status: '已签收' })]);
    await ingest(env, newer);
    for (let i = 0; i < 5; i++) await ingest(env, older); // 更旧的报表后到：不能覆盖 O1
    const rows = await orders(env);
    expect(rows.map((r) => [r.orderNo, r.rawStatus])).toEqual([
      ['O1', '已签收'],
      ['O2', '待发货'],
    ]);
  });

  it('事件的日期范围只覆盖实际发生变化的日期', async () => {
    const env = await orderEnv();
    await ingest(env, orderCsv('2026-09-22 08:00:00', [orderLine({ no: 'O1', at: '2026-09-18 10:00:00', status: '已签收' })]));
    await ingest(env, orderCsv('2026-09-20 08:00:00', [
      orderLine({ no: 'O1', at: '2026-09-18 10:00:00' }), // 更旧的数据，不覆盖，日期不算变化
      orderLine({ no: 'O3', at: '2026-09-19 10:00:00' }),
    ]));
    expect(env.published.at(-1)?.payload).toMatchObject({ dateFrom: '2026-09-19', dateTo: '2026-09-19' });
  });

  it('无法识别的退款状态：保存原值，refundType 为空并标记', async () => {
    const env = await orderEnv();
    await ingest(env, orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1', refund: '某种新状态' })]));
    expect((await orders(env))[0]).toMatchObject({ refundType: null, refundStatusUnrecognized: true });
  });

  it('009：报表带子订单号时，同一订单号的多行各存一条；重复上传不重复', async () => {
    const env = await orderEnv();
    const body = Buffer.from(
      ['导出时间：2026-09-20 08:00:00', `${ORDER_HEADER},子订单编号`, `${orderLine({ no: 'T1', income: '30' })},1`, `${orderLine({ no: 'T1', income: '20' })},2`].join('\n'),
      'utf8',
    );
    await ingest(env, body);
    await ingest(env, body);
    expect((await orders(env)).map((o) => [o.orderNo, o.lineNo, o.sellerIncome.toFixed(2)])).toEqual([
      ['T1', '1', '30.00'],
      ['T1', '2', '20.00'],
    ]);
  });

  it('009：上传带平台时必须与绑定的平台一致（409 PLATFORM_MISMATCH）；不带时按绑定的平台（兼容旧版插件）', async () => {
    const env = await orderEnv();
    const body = orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1' })]);
    await expect(handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { platform: 'TAOBAO' }), file(body))).rejects.toMatchObject({ status: 409, code: 'PLATFORM_MISMATCH' });
    await expect(handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { platform: 'DOUYIN' }), file(body))).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
    expect((await handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { platform: 'PDD' }), file(body))).status).toBe('RECEIVED');
    const noPlatform = orderCsv('2026-09-20 09:00:00', [orderLine({ no: 'O2' })]);
    expect((await handleUpload(env.deps, tenantScope(env.tenantId), fields(env), file(noPlatform))).status).toBe('RECEIVED');
  });

  it('跨租户：订单写入器的 raw SQL 带租户条件，其他租户同店铺号的订单不会被覆盖', async () => {
    const env = await orderEnv();
    await env.deps.db.order.create({
      data: {
        tenantId: 'someone-else', storeId: env.storeId, platform: 'PDD', orderNo: 'O1', orderedAt: new Date(), productId: 'x', skuId: 'x',
        quantity: 1, sellerIncome: '1', province: '未知', rawStatus: 'x', bizDate: new Date('2026-09-19'),
        sourceBatchId: 'x', sourceExportedAt: new Date('2020-01-01'), ruleVersion: 'x',
      },
    });
    await ingest(env, orderCsv('2026-09-20 08:00:00', [orderLine({ no: 'O1', income: '99' })]));
    const other = await env.deps.db.order.findFirst({ where: { tenantId: 'someone-else', storeId: env.storeId, orderNo: 'O1' } });
    expect(other?.sellerIncome.toFixed(0)).toBe('1');
    expect(await orders(env)).toHaveLength(0);
  });
});
