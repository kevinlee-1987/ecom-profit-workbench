import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db.js';
import { D, sum, type Dec } from '../../shared/decimal.js';
import type { TenantScope } from '../../shared/tenant/scope.js';
import { productBreakeven, type ProductBreakevenResult } from '../core/breakeven.js';
import { planVerdict } from '../core/plan-verdict.js';

export const BREAKEVEN_WINDOWS = [1, 7, 14, 30] as const;
const MAX_WINDOW = 30;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => ymd(new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000));
/** 统计期截止到北京时间的昨天（不含今天，contracts/profit-api.md） */
export const yesterdayShanghai = (now: Date = new Date()) => addDays(new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10), -1);

interface ProductRow {
  skuId: string;
  date: string;
  income: Dec;
  prePromoProfit: Dec;
}

/**
 * 商品保本 ROI 与推广计划盈亏（005 T050、T085；research R8）：按窗口 1/7/14/30 天计算。
 * - 商品：窗口内有成本的订单汇总推广前利润率；窗口内没有订单时扩到 30 天，记录 effectiveWindowDays
 * - 计划：窗口内的推广日数据 × 各商品（同一口径的）利润率，调用 planVerdict，并写入所推商品的明细 productDetail
 * 结果按 (run, 店铺) 整体替换。
 */
export async function computeBreakeven(db: Db, scope: TenantScope, storeId: string, runId: string, asOfDate: string): Promise<{ products: number; plans: number }> {
  const from30 = addDays(asOfDate, -(MAX_WINDOW - 1));
  const range = { gte: new Date(`${from30}T00:00:00Z`), lte: new Date(`${asOfDate}T00:00:00Z`) };
  const [orders, promo] = await Promise.all([
    db.orderProfit.findMany({
      where: { tenantId: scope.tenantId, runId, storeId, costMissing: false, orderBizDate: range },
      select: { productId: true, skuId: true, orderBizDate: true, income: true, prePromoProfit: true },
    }),
    db.promoDaily.findMany({ where: { tenantId: scope.tenantId, storeId, bizDate: range }, orderBy: { bizDate: 'asc' } }),
  ]);

  const byProduct = new Map<string, ProductRow[]>();
  for (const o of orders) {
    const list = byProduct.get(o.productId) ?? [];
    list.push({ skuId: o.skuId, date: ymd(o.orderBizDate), income: D(o.income.toString()), prePromoProfit: D(o.prePromoProfit.toString()) });
    byProduct.set(o.productId, list);
  }
  const productIds = new Set([...byProduct.keys(), ...promo.map((p) => p.productId)]);

  const products: Prisma.ProductBreakevenCreateManyInput[] = [];
  const plans: Prisma.PlanProfitabilityCreateManyInput[] = [];
  for (const w of BREAKEVEN_WINDOWS) {
    const from = addDays(asOfDate, -(w - 1));
    const margins = new Map<string, Dec | null>();
    for (const productId of productIds) {
      const all = byProduct.get(productId) ?? [];
      let rows = all.filter((r) => r.date >= from);
      let effective: number = w;
      if (rows.length === 0 && w < MAX_WINDOW) {
        rows = all;
        effective = MAX_WINDOW;
      }
      const r: ProductBreakevenResult = productBreakeven(rows);
      margins.set(productId, r.margin);
      products.push({
        tenantId: scope.tenantId,
        storeId,
        runId,
        productId,
        windowDays: w,
        asOfDate: new Date(`${asOfDate}T00:00:00Z`),
        income: sum(rows.map((x) => x.income)).toFixed(4),
        prePromoProfit: sum(rows.map((x) => x.prePromoProfit)).toFixed(4),
        prePromoMargin: r.margin?.toFixed(8) ?? null,
        breakevenRoi: r.breakevenRoi?.toFixed(8) ?? null,
        flag: r.flag,
        effectiveWindowDays: effective,
        skuDetail: r.skuDetail.map((s) => ({ ...s })),
      });
    }

    const byPlan = new Map<string, { planName: string; planType: string; items: Map<string, { spend: Dec; gmv: Dec }> }>();
    for (const p of promo) {
      if (ymd(p.bizDate) < from) continue;
      const plan = byPlan.get(p.planId) ?? { planName: p.planName, planType: p.planType, items: new Map() };
      plan.planName = p.planName; // 取最新的计划名称
      const item = plan.items.get(p.productId) ?? { spend: new D(0), gmv: new D(0) };
      plan.items.set(p.productId, { spend: item.spend.plus(p.spend.toString()), gmv: item.gmv.plus(p.gmv.toString()) });
      byPlan.set(p.planId, plan);
    }
    for (const [planId, plan] of byPlan) {
      const items = [...plan.items].sort(([a], [b]) => (a < b ? -1 : 1)).map(([productId, v]) => ({ productId, ...v }));
      const v = planVerdict({ spend: sum(items.map((i) => i.spend)), items }, margins);
      plans.push({
        tenantId: scope.tenantId,
        storeId,
        runId,
        planId,
        planName: plan.planName,
        planType: plan.planType,
        windowDays: w,
        asOfDate: new Date(`${asOfDate}T00:00:00Z`),
        spend: sum(items.map((i) => i.spend)).toFixed(4),
        gmv: sum(items.map((i) => i.gmv)).toFixed(4),
        actualRoi: v.actualRoi?.toFixed(8) ?? null,
        breakevenRoi: v.breakevenRoi?.toFixed(8) ?? null,
        verdict: v.verdict,
        estimatedLoss: v.estimatedLoss?.toFixed(4) ?? null,
        suggestedMinRoi: v.suggestedMinRoi?.toFixed(2) ?? null,
        lossWithoutPromo: v.lossWithoutPromo,
        lossPer100: v.lossPer100?.toFixed(4) ?? null,
        productDetail: v.productDetail.map((d) => ({
          productId: d.productId,
          spend: d.spend?.toFixed(4) ?? null,
          gmv: d.gmv.toFixed(4),
          gmvShare: d.gmvShare.toFixed(8),
          breakevenRoi: d.breakevenRoi?.toFixed(8) ?? null,
          flag: d.flag,
        })),
      });
    }
  }

  await db.$transaction([
    db.productBreakeven.deleteMany({ where: { tenantId: scope.tenantId, runId, storeId } }),
    db.planProfitability.deleteMany({ where: { tenantId: scope.tenantId, runId, storeId } }),
    db.productBreakeven.createMany({ data: products }),
    db.planProfitability.createMany({ data: plans }),
  ]);
  return { products: products.length, plans: plans.length };
}
