import type { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../shared/db.js';
import { D, type Dec } from '../../shared/decimal.js';
import type { TenantScope } from '../../shared/tenant/scope.js';

export const DATE_BASES = ['ORDER_DATE', 'SETTLEMENT_DATE'] as const;
export type DateBasis = (typeof DATE_BASES)[number];

interface Acc {
  orderCount: number;
  costMissingCount: number;
  income: Dec;
  costedIncome: Dec;
  estimatedProfit: Dec;
  actualProfit: Dec;
  combinedProfit: Dec;
  settledOrderCount: number;
  settledIncome: Dec;
  promoPendingCount: number;
  byFeeKind: Map<string, { estimated: Dec; actual: Dec; combined: Dec }>;
}

const zero = () => new D(0);
const newAcc = (): Acc => ({
  orderCount: 0,
  costMissingCount: 0,
  income: zero(),
  costedIncome: zero(),
  estimatedProfit: zero(),
  actualProfit: zero(),
  combinedProfit: zero(),
  settledOrderCount: 0,
  settledIncome: zero(),
  promoPendingCount: 0,
  byFeeKind: new Map(),
});

function addFee(acc: Acc, kind: string, part: 'estimated' | 'actual' | 'combined', amount: Dec): void {
  const cur = acc.byFeeKind.get(kind) ?? { estimated: zero(), actual: zero(), combined: zero() };
  cur[part] = cur[part].plus(amount);
  acc.byFeeKind.set(kind, cur);
}

/**
 * 写 ProfitDaily（005 T039、T060、T084；data-model C8）：按 (run, 店铺, 日, 口径) 整体替换。
 * - ORDER_DATE：按下单日归日；SETTLEMENT_DATE：只含已对账订单，按结算日归日
 * - 成本缺失的订单不计入利润合计，但计入 orderCount、costMissingCount 和成交额；costCoverage = 有成本订单成交额 ÷ 总成交额
 * - combinedProfit：已对账取实际利润，其余取预估利润；byFeeKind[k].combined 同理
 * - productId 为空的店铺级行只放店铺层面的项：未分摊推广费（按推广日）和未匹配流水（按发生日），两种口径都计入
 */
export async function aggregateDays(db: Db, scope: TenantScope, storeId: string, runId: string, dates: readonly string[], bases: readonly DateBasis[] = DATE_BASES): Promise<number> {
  const uniq = [...new Set(dates)];
  if (uniq.length === 0) return 0;
  const dayDates = uniq.map((d) => new Date(`${d}T00:00:00Z`));
  const rows: Prisma.ProfitDailyCreateManyInput[] = [];

  const [unallocated, unmatched] = await Promise.all([
    db.unallocatedPromo.findMany({ where: { tenantId: scope.tenantId, storeId, bizDate: { in: dayDates } } }),
    db.unmatchedBillFlow.findMany({ where: { tenantId: scope.tenantId, storeId, bizDate: { in: dayDates } } }),
  ]);

  for (const basis of bases) {
    const orders = await db.orderProfit.findMany({
      where: {
        tenantId: scope.tenantId,
        runId,
        storeId,
        ...(basis === 'ORDER_DATE' ? { orderBizDate: { in: dayDates } } : { settlementBizDate: { in: dayDates } }),
      },
      include: { components: { select: { feeKind: true, basis: true, amount: true } } },
    });
    const groups = new Map<string, Acc>();
    const acc = (date: string, productId: string | null) => {
      const k = `${date}|${productId ?? ''}`;
      let a = groups.get(k);
      if (!a) {
        a = newAcc();
        groups.set(k, a);
      }
      return a;
    };

    for (const o of orders) {
      const date = ((basis === 'ORDER_DATE' ? o.orderBizDate : o.settlementBizDate) as Date).toISOString().slice(0, 10);
      const a = acc(date, o.productId);
      const income = D(o.income.toString());
      const settled = o.actualProfit !== null;
      a.orderCount++;
      a.income = a.income.plus(income);
      if (o.promoPending) a.promoPendingCount++;
      if (settled) {
        a.settledOrderCount++;
        a.settledIncome = a.settledIncome.plus(income);
      }
      if (o.costMissing) {
        a.costMissingCount++;
        continue;
      }
      a.costedIncome = a.costedIncome.plus(income);
      const est = D(o.estimatedProfit.toString());
      const act = o.actualProfit === null ? null : D(o.actualProfit.toString());
      a.estimatedProfit = a.estimatedProfit.plus(est);
      if (act) a.actualProfit = a.actualProfit.plus(act);
      a.combinedProfit = a.combinedProfit.plus(act ?? est);
      for (const c of o.components) {
        const amount = D(c.amount.toString());
        if (c.basis === 'ESTIMATED') addFee(a, c.feeKind, 'estimated', amount);
        else addFee(a, c.feeKind, 'actual', amount);
        if ((c.basis === 'ACTUAL') === settled) addFee(a, c.feeKind, 'combined', amount);
      }
    }

    // 店铺级行：未分摊推广费（预估、实际、综合都计入）和未匹配流水（实际、综合计入）
    for (const u of unallocated) {
      const a = acc(u.bizDate.toISOString().slice(0, 10), null);
      const amount = D(u.amount.toString()).negated();
      a.estimatedProfit = a.estimatedProfit.plus(amount);
      a.actualProfit = a.actualProfit.plus(amount);
      a.combinedProfit = a.combinedProfit.plus(amount);
      for (const part of ['estimated', 'actual', 'combined'] as const) addFee(a, 'PROMO', part, amount);
    }
    for (const u of unmatched) {
      const a = acc(u.bizDate.toISOString().slice(0, 10), null);
      const amount = D(u.amount.toString());
      a.actualProfit = a.actualProfit.plus(amount);
      a.combinedProfit = a.combinedProfit.plus(amount);
      addFee(a, u.feeKind, 'actual', amount);
      addFee(a, u.feeKind, 'combined', amount);
    }

    for (const [k, a] of groups) {
      const i = k.indexOf('|');
      const productId = k.slice(i + 1) || null;
      rows.push({
        tenantId: scope.tenantId,
        storeId,
        runId,
        productId,
        bizDate: new Date(`${k.slice(0, i)}T00:00:00Z`),
        dateBasis: basis,
        orderCount: a.orderCount,
        costMissingCount: a.costMissingCount,
        income: a.income.toFixed(4),
        estimatedProfit: a.estimatedProfit.toFixed(4),
        actualProfit: a.actualProfit.toFixed(4),
        combinedProfit: a.combinedProfit.toFixed(4),
        settledOrderCount: a.settledOrderCount,
        settledIncome: a.settledIncome.toFixed(4),
        promoPendingCount: a.promoPendingCount,
        costedIncome: a.costedIncome.toFixed(4),
        costCoverage: a.income.isZero() ? null : a.costedIncome.div(a.income).toFixed(8),
        byFeeKind: Object.fromEntries(
          [...a.byFeeKind].map(([kind, v]) => [kind, { estimated: v.estimated.toFixed(4), actual: v.actual.toFixed(4), combined: v.combined.toFixed(4) }]),
        ),
      });
    }
  }

  await db.$transaction([
    db.profitDaily.deleteMany({ where: { tenantId: scope.tenantId, runId, storeId, dateBasis: { in: [...bases] }, bizDate: { in: dayDates } } }),
    db.profitDaily.createMany({ data: rows }),
  ]);
  return rows.length;
}
