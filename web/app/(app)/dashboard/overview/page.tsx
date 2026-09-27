import { collectAlerts } from '@pdd-profit/server/dashboard/services/alerts.service.js';
import { getOverviewView, getVarianceView } from '@pdd-profit/server/dashboard/services/overview-view.js';
import { D } from '@pdd-profit/server/shared/decimal.js';
import { DashboardShell } from '../../../../components/dashboard/DashboardShell.js';
import { ExportButton } from '../../../../components/dashboard/ExportButton.js';
import { Money, Pct, SignedMoney } from '../../../../components/dashboard/Num.js';
import { PageState } from '../../../../components/dashboard/PageState.js';
import { Card, EmptyState, TableWrap, td, tdNum, th } from '../../../../components/dashboard/States.js';
import { TrendChart } from '../../../../components/dashboard/TrendChart.js';
import { profitDeps } from '../../../../lib/deps.js';
import { DATE_BASIS_LABEL, FEE_KIND_LABEL, label } from '../../../../lib/dashboard/labels.js';
import { getDashboardContext, type SearchParams } from '../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

/** 利润总览（006 US2、contracts/pages.md 第 6 节）：综合利润是主数字，可展开预估 / 实际；费用拆解；预估—实际差异 */
export default async function OverviewPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const pc = await getDashboardContext('overview', await searchParams, '/dashboard/overview');
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  const { ctx } = pc;
  const deps = profitDeps();
  const v = await getOverviewView(deps, ctx);
  const [alerts, variance] = await Promise.all([
    collectAlerts(deps, ctx, { costCoverage: v.costCoverage, missingCostProducts: v.missingCostProducts }),
    getVarianceView(deps, ctx, 20),
  ]);
  const t = v.totals;
  const noOrders = t.orderCount === 0;
  // 成本表为空（有订单但没有一笔有成本）：利润显示「待补录成本」
  const allMissing = !noOrders && v.costCoverage !== null && D(v.costCoverage).isZero();

  return (
    <DashboardShell ctx={ctx} active="overview" alerts={alerts} show={{ granularity: true, basis: true }}>
      {noOrders ? (
        <EmptyState title="所选时间内没有订单" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi title="销售额">
              <Money v={t.income} />
            </Kpi>
            <Kpi title="综合利润" hint="已结算订单用实际利润，未结算订单用预估利润">
              {allMissing ? <span className="text-amber-700">待补录成本</span> : <SignedMoney v={t.combinedProfit} />}
            </Kpi>
            <Kpi title="利润率">
              <Pct v={t.margin} />
            </Kpi>
            <Kpi title="已结算占比">
              <Pct v={t.settledIncomeRatio} />
            </Kpi>
          </div>
          <details className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm">
            <summary className="cursor-pointer text-gray-600">展开预估 / 实际</summary>
            <p className="mt-2">
              预估利润 <SignedMoney v={t.estimatedProfit} />
              <span className="ml-4">实际利润</span>（已结算 {t.settledOrderCount} 单） <SignedMoney v={t.actualProfit} />
            </p>
          </details>
          {v.promoPendingOrderCount > 0 && (
            <p className="rounded bg-amber-50 px-3 py-2 text-sm text-amber-900">{v.promoPendingOrderCount} 笔订单的推广费待更新，利润暂按不含推广费计算</p>
          )}

          <Card title={`趋势（${DATE_BASIS_LABEL[v.basis]}）`} extra={<ExportButton view="overview" filter={ctx.filter} />}>
            <TrendChart data={v.series} />
          </Card>

          <Card title={`费用拆解（${DATE_BASIS_LABEL[v.basis]}）`}>
            <TableWrap>
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={th}>项目</th>
                    <th className={`${th} text-right`}>预估</th>
                    <th className={`${th} text-right`}>实际</th>
                    <th className={`${th} text-right`}>综合</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(t.byFeeKind).map(([k, x]) => (
                    <tr key={k} className="border-t border-gray-100">
                      <td className={td}>{label(FEE_KIND_LABEL, k)}</td>
                      <td className={tdNum}>
                        <SignedMoney v={x.estimated} />
                      </td>
                      <td className={tdNum}>
                        <SignedMoney v={x.actual} />
                      </td>
                      <td className={tdNum}>
                        <SignedMoney v={x.combined} />
                      </td>
                    </tr>
                  ))}
                  <tr className="border-t border-gray-200 bg-gray-50">
                    <td className={td} colSpan={4}>
                      <details>
                        <summary className="cursor-pointer">店铺层面（已计入上面各项和利润合计）</summary>
                        <p className="mt-1 text-gray-600">
                          未匹配账单流水 <SignedMoney v={v.storeLevel.unmatchedBillTotal} />
                          <span className="ml-4">未分摊推广费</span> <Money v={v.storeLevel.unallocatedPromoTotal} />
                        </p>
                      </details>
                    </td>
                  </tr>
                </tbody>
              </table>
            </TableWrap>
          </Card>

          <Card title="预估—实际差异（已结算订单，按差额从大到小）">
            {variance.orders.length === 0 ? (
              <p className="text-sm text-gray-500">所选时间内还没有结算的订单</p>
            ) : (
              <TableWrap>
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className={th}>订单号</th>
                      <th className={`${th} text-right`}>预估</th>
                      <th className={`${th} text-right`}>实际</th>
                      <th className={`${th} text-right`}>差额</th>
                    </tr>
                  </thead>
                  <tbody>
                    {variance.orders.map((o) => (
                      <tr key={`${o.storeId}-${o.orderNo}`} className="border-t border-gray-100">
                        <td className={td}>
                          <a className="text-blue-700 underline" href={`/dashboard/orders/${o.storeId}/${encodeURIComponent(o.orderNo)}`}>
                            {o.orderNo}
                          </a>
                        </td>
                        <td className={tdNum}>
                          <SignedMoney v={o.estimatedProfit} />
                        </td>
                        <td className={tdNum}>
                          <SignedMoney v={o.actualProfit} />
                        </td>
                        <td className={tdNum}>
                          <SignedMoney v={o.diff} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Card>
        </>
      )}
    </DashboardShell>
  );
}

function Kpi({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3">
      <p className="text-xs text-gray-500" title={hint}>
        {title}
        {hint && <span className="ml-1 cursor-help">ⓘ</span>}
      </p>
      <p className="mt-1 text-xl font-semibold">{children}</p>
    </div>
  );
}
