import { randomUUID } from 'node:crypto';
import type { ProfitDeps } from '../../../src/profit/deps.js';
import { runProfitJob } from '../../../src/profit/jobs/process.js';
import type { ProfitJobName } from '../../../src/profit/jobs/queue.js';
import type { QuotaChecker, QuotaResult } from '../../../src/shared/quota.js';
import { UnlimitedVisibleRange } from '../../../src/shared/visible-range.js';
import { InMemoryStoreBindingLookup } from '../../../src/shared/tenancy/store-lookup.js';
import { tenantScope, type TenantScope } from '../../../src/shared/tenant/scope.js';
import { sharedClients } from '../ingest/helpers.js';

export { closeShared } from '../ingest/helpers.js';

export class TestQuota implements QuotaChecker {
  rebuild: QuotaResult = { ok: true };
  async checkUpload(): Promise<QuotaResult> {
    return { ok: true };
  }
  async checkRebuild(): Promise<QuotaResult> {
    return this.rebuild;
  }
}

export interface ProfitEnv {
  deps: ProfitDeps;
  tenantId: string;
  scope: TenantScope;
  stores: [string, string];
  quota: TestQuota;
  queued: Array<{ name: string; data: Record<string, unknown>; jobId: string }>;
}

export async function makeProfitEnv(): Promise<ProfitEnv> {
  const { db, redis } = sharedClients();
  const tenantId = `t${randomUUID().replaceAll('-', '')}`;
  const stores = [0, 1].map(() => `s${randomUUID().replaceAll('-', '').slice(0, 12)}`) as [string, string];
  const quota = new TestQuota();
  const queued: ProfitEnv['queued'] = [];
  const deps: ProfitDeps = {
    db,
    redis,
    stores: new InMemoryStoreBindingLookup(stores.map((storeId, i) => ({ storeId, tenantId, platform: 'PDD', platformStoreId: `PDD${i}`, status: 'ACTIVE' as const, syncEnabled: true }))),
    quota,
    visible: new UnlimitedVisibleRange(),
    queue: {
      add: async (name, data, o) => {
        if (!queued.some((q) => q.jobId === o.jobId)) queued.push({ name, data, jobId: o.jobId });
      },
    },
  };
  return { deps, tenantId, scope: tenantScope(tenantId), stores, quota, queued };
}

/** 按入队顺序执行全部利润任务（任务里还会再入队，直到清空） */
export async function drain(env: ProfitEnv): Promise<number> {
  let n = 0;
  while (env.queued.length > 0) {
    const job = env.queued.shift() as ProfitEnv['queued'][number];
    await runProfitJob(env.deps, job.name as ProfitJobName, job.data, job.jobId);
    n++;
  }
  return n;
}

export interface OrderSeed {
  orderNo: string;
  date: string;
  productId?: string;
  skuId?: string;
  merchantCode?: string | null;
  income?: string;
  qty?: number;
  received?: boolean;
  refundType?: 'BEFORE_SHIP' | 'REFUND_ONLY' | 'RETURN_REFUND' | 'PARTIAL' | null;
  refundAmount?: string | null;
  storeId?: string;
  /** 009：默认拼多多 */
  platform?: string;
  /** 009：子订单号，默认空字符串 */
  lineNo?: string;
}

/** 下单时间取当天上午 10 点（北京时间） */
const at = (date: string) => new Date(`${date}T10:00:00+08:00`);

export async function seedOrders(env: ProfitEnv, list: OrderSeed[]): Promise<void> {
  await env.deps.db.order.createMany({
    data: list.map((o) => ({
      tenantId: env.tenantId,
      storeId: o.storeId ?? env.stores[0],
      platform: o.platform ?? 'PDD',
      orderNo: o.orderNo,
      lineNo: o.lineNo ?? '',
      orderedAt: at(o.date),
      paidAt: at(o.date),
      receivedAt: o.received ? at(o.date) : null,
      productId: o.productId ?? 'P1',
      skuId: o.skuId ?? 'K1',
      merchantCode: o.merchantCode ?? null,
      quantity: o.qty ?? 1,
      sellerIncome: o.income ?? '100',
      province: '浙江省',
      rawStatus: o.received ? '已签收' : '待发货',
      refundType: o.refundType ?? null,
      refundAmount: o.refundAmount ?? null,
      bizDate: new Date(`${o.date}T00:00:00Z`),
      sourceBatchId: 'seed',
      sourceExportedAt: new Date(),
      ruleVersion: 'seed',
    })),
  });
}

export async function updateOrder(env: ProfitEnv, orderNo: string, data: Record<string, unknown>): Promise<void> {
  await env.deps.db.order.updateMany({ where: { tenantId: env.tenantId, orderNo }, data });
}

export async function seedCost(env: ProfitEnv, keyType: 'MERCHANT_CODE' | 'SKU_ID' | 'PRODUCT_ID', keyValue: string, unitCost: string, effectiveFrom = '1970-01-01', storeId: string | null = env.stores[0]): Promise<void> {
  await env.deps.db.costRecord.create({
    data: { tenantId: env.tenantId, keyType, keyValue, storeId, unitCost, effectiveFrom: new Date(`${effectiveFrom}T00:00:00Z`), createdBy: 't', updatedBy: 't' },
  });
}

export async function seedSellerFee(env: ProfitEnv, waybill = '2', packaging = '1', ratio = '1', storeId: string = env.stores[0]): Promise<void> {
  await env.deps.db.sellerFeeConfig.create({
    data: { tenantId: env.tenantId, storeId, waybillPerOrder: waybill, packagingPerUnit: packaging, returnRecoveryRatio: ratio, effectiveFrom: new Date('1970-01-01T00:00:00Z'), createdBy: 't' },
  });
}

/** 推广日数据，并登记一个覆盖这些日期的 PROMO 批次（表示当天推广报表已同步） */
export async function seedPromo(env: ProfitEnv, dates: string[], rows: Array<{ planId?: string; productId: string; date: string; spend: string; gmv?: string }>, storeId: string = env.stores[0]): Promise<void> {
  if (rows.length > 0) {
    await env.deps.db.promoDaily.createMany({
      data: rows.map((r) => ({
        tenantId: env.tenantId,
        storeId,
        platform: 'PDD',
        planId: r.planId ?? 'PL1',
        planName: `计划${r.planId ?? 'PL1'}`,
        planType: 'SEARCH',
        productId: r.productId,
        bizDate: new Date(`${r.date}T00:00:00Z`),
        spend: r.spend,
        gmv: r.gmv ?? '0',
        sourceBatchId: 'seed',
        sourceExportedAt: new Date(),
        ruleVersion: 'seed',
      })),
    });
  }
  const sorted = [...dates].sort();
  await env.deps.db.ingestBatch.create({
    data: {
      tenantId: env.tenantId,
      storeId,
      platform: 'PDD',
      kind: 'PROMO',
      subKind: 'SEARCH',
      status: 'SUCCEEDED',
      fileName: 'p.csv',
      fileSize: 1,
      fileSha256: randomUUID(),
      exportedAt: new Date(),
      exportedAtSource: 'PLUGIN',
      rangeFrom: new Date(`${sorted[0]}T00:00:00Z`),
      rangeTo: new Date(`${sorted[sorted.length - 1]}T00:00:00Z`),
      pluginVersion: '0.1.0',
      platformStoreIdReported: 'PDD0',
    },
  });
}

export async function seedBill(env: ProfitEnv, rows: Array<{ flowNo: string; orderNo?: string | null; rawType: string; amount: string; at: string }>, storeId: string = env.stores[0]): Promise<void> {
  await env.deps.db.billFlow.createMany({
    data: rows.map((r) => ({
      tenantId: env.tenantId,
      storeId,
      platform: 'PDD',
      flowNo: r.flowNo,
      orderNo: r.orderNo ?? null,
      rawType: r.rawType,
      amount: r.amount,
      occurredAt: new Date(`${r.at}T12:00:00+08:00`),
      bizDate: new Date(`${r.at}T00:00:00Z`),
      sourceBatchId: 'seed',
      sourceExportedAt: new Date(),
      ruleVersion: 'seed',
    })),
  });
}

export const ingestEvent = (env: ProfitEnv, kind: 'ORDER' | 'BILL' | 'PROMO', dateFrom: string, dateTo = dateFrom, storeId: string = env.stores[0]) => ({
  tenantId: env.tenantId,
  storeId,
  kind,
  dateFrom,
  dateTo,
  ingestId: randomUUID(),
});

export async function profits(env: ProfitEnv, storeId: string = env.stores[0]) {
  const state = await env.deps.db.storeProfitState.findFirst({ where: { tenantId: env.tenantId, storeId } });
  if (!state) return [];
  return env.deps.db.orderProfit.findMany({ where: { tenantId: env.tenantId, runId: state.activeRunId, storeId }, include: { components: true }, orderBy: { orderNo: 'asc' } });
}

export async function daily(env: ProfitEnv, dateBasis: 'ORDER_DATE' | 'SETTLEMENT_DATE' = 'ORDER_DATE', storeId: string = env.stores[0]) {
  const state = await env.deps.db.storeProfitState.findFirst({ where: { tenantId: env.tenantId, storeId } });
  if (!state) return [];
  return env.deps.db.profitDaily.findMany({ where: { tenantId: env.tenantId, runId: state.activeRunId, storeId, dateBasis }, orderBy: [{ bizDate: 'asc' }, { productId: 'asc' }] });
}
