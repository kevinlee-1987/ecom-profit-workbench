import { createSession } from '../../../src/auth/session.js';
import { addDays, beijingToday } from '../../../src/dashboard/filter.js';
import { login, randomPhone } from '../../integration/auth/helpers.js';
import { makeDashEnv, seedCatalog, seedDaily, seedPlans, seedProductBreakeven, seedSync, type DailySeed, type DashEnv, type PlanSeed } from './builders.js';

/**
 * 端到端测试数据（006 T012 / T060、007 T052），按 quickstart.md「前置条件」精简：日期都相对今天（北京时间），看板用真实时钟。
 * - 租户 A（内测）：3 家店；店铺 1 有示例亏钱计划（实际 ROI 3.00、保本 ROI 4.00、估算亏损 250.00）、今日实时快照、商品流量，订单报表 25 小时未同步；
 *   店铺 3 已暂停同步；另有一名只读成员
 * - 租户 B（免费版）：1 家店，数据覆盖 30 天
 * - 租户 C（内测）：20 家店，用于保本 ROI 首屏耗时
 */
export interface E2eSeed {
  a: { tenantId: string; ownerSid: string; viewerSid: string; stores: string[] };
  b: { tenantId: string; ownerSid: string; stores: string[] };
  c: { tenantId: string; ownerSid: string; stores: string[] };
}

const H = 3_600_000;

function days(today: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addDays(today, -(i + 1)));
}

function dailyRows(storeId: string, dates: string[], products: Array<[string, string, string]>): DailySeed[] {
  return dates.flatMap((date) => products.map(([productId, income, profit]) => ({ storeId, date, productId, income, combinedProfit: profit, estimatedProfit: profit, orderCount: 3 })));
}

async function freshSync(env: DashEnv, storeId: string, now: number, orderAgeHours = 1): Promise<void> {
  await seedSync(env, storeId, [
    { kind: 'ORDER', lastSuccessAt: new Date(now - orderAgeHours * H) },
    { kind: 'BILL', lastSuccessAt: new Date(now - H) },
    { kind: 'PROMO', lastSuccessAt: new Date(now - H) },
    { kind: 'PRODUCT', lastSuccessAt: new Date(now - H) },
  ]);
}

export async function seedE2e(now: Date = new Date()): Promise<E2eSeed> {
  const today = beijingToday(now);
  const asOf = addDays(today, -1);
  const last30 = days(today, 30);
  const t = now.getTime();

  // 租户 A
  const a = await makeDashEnv(3);
  const [a1, a2, a3] = a.stores as [string, string, string];
  await seedCatalog(a, a1, 'P1', '保温杯');
  await seedCatalog(a, a1, 'P2', '雨伞');
  await seedCatalog(a, a2, 'P4', 'T恤');
  await seedCatalog(a, a3, 'P5', '帽子');
  await seedDaily(a, [
    ...dailyRows(a1, last30, [
      ['P1', '300', '45'],
      ['P2', '100', '-12'],
    ]),
    ...dailyRows(a2, last30, [['P4', '200', '30']]),
    ...dailyRows(a3, last30, [['P5', '50', '5']]),
  ]);
  // 按结算日口径：8 天前及更早下单的订单已结算
  await seedDaily(
    a,
    dailyRows(a1, last30.slice(7), [['P1', '300', '40']]).map((r) => ({ ...r, basis: 'SETTLEMENT_DATE' as const, actualProfit: '40', estimatedProfit: '45', settledOrderCount: 3, settledIncome: '300' })),
  );
  const plans: PlanSeed[] = [
    { storeId: a1, planId: 'PL1', planName: '搜索-保温杯主推', window: 7, spend: '1000', gmv: '3000', actualRoi: '3', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '250', lossPer100: '25', suggestedMinRoi: '4.00' },
    { storeId: a1, planId: 'PL1', planName: '搜索-保温杯主推', window: 30, spend: '4000', gmv: '14000', actualRoi: '3.5', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '500', lossPer100: '12.5', suggestedMinRoi: '4.00' },
    { storeId: a1, planId: 'PL2', planName: '场景-雨伞', window: 7, spend: '200', gmv: '1000', actualRoi: '5', breakevenRoi: '3', verdict: 'PROFIT' },
    { storeId: a1, planId: 'PL2', planName: '场景-雨伞', window: 30, spend: '800', gmv: '4000', actualRoi: '5', breakevenRoi: '3', verdict: 'PROFIT' },
    { storeId: a2, planId: 'PL3', planName: '搜索-T恤', window: 7, spend: '100', gmv: '600', actualRoi: '6', breakevenRoi: '3', verdict: 'PROFIT' },
    { storeId: a2, planId: 'PL3', planName: '搜索-T恤', window: 30, spend: '400', gmv: '2400', actualRoi: '6', breakevenRoi: '3', verdict: 'PROFIT' },
  ];
  for (const w of [7, 30]) await seedPlans(a, plans.filter((p) => p.window === w), asOf);
  for (const w of [7, 30]) await seedProductBreakeven(a, [{ storeId: a1, productId: 'P1', window: w }], asOf);
  await a.deps.db.promoRealtimeSnapshot.create({
    data: { tenantId: a.tenantId, storeId: a1, planId: 'PL1', bizDate: new Date(`${today}T00:00:00Z`), planName: '搜索-保温杯主推', planType: 'SEARCH', spend: '120', gmv: '300', capturedAt: new Date(t - 10 * 60_000) },
  });
  // 商品漏斗（quickstart 人工验证第 6 条）：保温杯访客 1,000、下单 60、支付 50；雨伞访客为 0
  const traffic = (productId: string, visitors: number, orderBuyers: number, paidBuyers: number, paidAmount: string) => ({
    tenantId: a.tenantId, storeId: a1, platform: 'PDD', productId, bizDate: new Date(`${asOf}T00:00:00Z`), visitors, orderBuyers, paidBuyers, paidUnits: paidBuyers, paidAmount, sourceBatchId: 'e2e', sourceExportedAt: now, ruleVersion: 'e2e',
  });
  await a.deps.db.productDaily.createMany({ data: [traffic('P1', 1000, 60, 50, '3000'), traffic('P2', 0, 0, 0, '0')] });
  await freshSync(a, a1, t, 25);
  await freshSync(a, a2, t);
  await freshSync(a, a3, t);
  await a.deps.db.store.updateMany({ where: { tenantId: a.tenantId, id: a3 }, data: { syncEnabled: false } });
  const viewer = await login(a.auth, randomPhone());
  await a.deps.db.membership.create({ data: { tenantId: a.tenantId, userId: viewer.user.id, role: 'VIEWER' } });
  const viewerSid = (await createSession(a.deps.db, { userId: viewer.user.id, activeTenantId: a.tenantId })).token;

  // 租户 B：免费版
  const b = await makeDashEnv(1, { plan: 'FREE' });
  const [b1] = b.stores as [string];
  await seedCatalog(b, b1, 'P1', '免费版商品');
  await seedDaily(b, dailyRows(b1, last30, [['P1', '100', '10']]));
  await seedPlans(b, [{ storeId: b1, planId: 'PB1', planName: '免费版计划', window: 7, spend: '100', gmv: '400', actualRoi: '4', breakevenRoi: '3', verdict: 'PROFIT' }], asOf);
  await freshSync(b, b1, t);

  // 租户 C：20 家店
  const c = await makeDashEnv(20);
  const rows: DailySeed[] = [];
  const cPlans: PlanSeed[] = [];
  for (const [i, s] of c.stores.entries()) {
    rows.push(...dailyRows(s, days(today, 30), Array.from({ length: 5 }, (_, k): [string, string, string] => [`P${k}`, '100', k === 0 ? '-5' : '12'])));
    for (let k = 0; k < 6; k++) {
      const loss = k % 3 === 0;
      cPlans.push({ storeId: s, planId: `PL${i}-${k}`, planName: `店${i + 1}计划${k + 1}`, window: 7, spend: '100', gmv: loss ? '300' : '600', actualRoi: loss ? '3' : '6', breakevenRoi: '4', verdict: loss ? 'LOSS' : 'PROFIT', ...(loss ? { estimatedLoss: '25', lossPer100: '25', suggestedMinRoi: '4.00' } : {}) });
    }
    await freshSync(c, s, t);
  }
  await seedDaily(c, rows);
  await seedPlans(c, cPlans, asOf);

  const sid = async (env: DashEnv) => (await createSession(env.deps.db, { userId: env.who.userId, activeTenantId: env.tenantId })).token;
  return {
    a: { tenantId: a.tenantId, ownerSid: await sid(a), viewerSid, stores: a.stores },
    b: { tenantId: b.tenantId, ownerSid: await sid(b), stores: b.stores },
    c: { tenantId: c.tenantId, ownerSid: await sid(c), stores: c.stores },
  };
}
