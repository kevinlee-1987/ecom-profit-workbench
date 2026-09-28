import { collectAlerts } from '@pdd-profit/server/dashboard/services/alerts.service.js';
import { getFunnelView } from '@pdd-profit/server/dashboard/services/funnel.js';
import { DashboardShell } from '../../../../components/dashboard/DashboardShell.js';
import { LossBadge, Money, Pct, SignedMoney } from '../../../../components/dashboard/Num.js';
import { PageState } from '../../../../components/dashboard/PageState.js';
import { Card, EmptyState, TableWrap, td, tdNum, th } from '../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../lib/deps.js';
import { getDashboardContext, type SearchParams } from '../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

/** 列分组：组标题和每组第一列左侧的细分隔线 */
const grp = 'border-b border-gray-100 px-2 pb-1 text-center';
const sep = 'border-l border-gray-100';

/** 商品漏斗（006 US6、contracts/pages.md 第 9 节）：访客 → 下单 → 支付 → 退款，与利润同表；缺数据「暂无数据」，分母为 0 显示「—」 */
export default async function FunnelPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const pc = await getDashboardContext('funnel', sp, '/dashboard/funnel');
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  const { ctx } = pc;
  const deps = profitDeps();
  const [v, alerts] = await Promise.all([getFunnelView(deps, ctx), collectAlerts(deps, ctx)]);
  const f = ctx.filter;
  const multi = ctx.scope.storeIds.length > 1;
  const link = (patch: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, x] of Object.entries(sp)) if (typeof x === 'string') p.set(k, x);
    for (const [k, x] of Object.entries(patch)) p.set(k, x);
    return `?${p.toString()}`;
  };
  const head = (key: string, text: string) => (
    <a href={link({ sort: key, order: f.sort === key && f.order === 'desc' ? 'asc' : 'desc', page: '1' })} className={f.sort === key ? 'font-medium text-gray-900' : 'text-blue-700'}>
      {text}
      {f.sort === key ? (f.order === 'desc' ? ' ↓' : ' ↑') : ''}
    </a>
  );
  const pages = Math.max(1, Math.ceil(v.total / f.pageSize));

  return (
    <DashboardShell ctx={ctx} active="funnel" alerts={alerts} show={{}}>
      <Card title="商品漏斗">
        {v.rows.length === 0 ? (
          <EmptyState title="所选时间内没有商品数据" />
        ) : (
          <TableWrap>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs text-gray-400">
                  <th colSpan={multi ? 2 : 1} />
                  <th colSpan={5} className={`${grp} font-normal`}>流量与成交</th>
                  <th colSpan={2} className={`${grp} font-normal`}>转化</th>
                  <th colSpan={2} className={`${grp} font-normal`}>售后</th>
                  <th colSpan={2} className={`${grp} font-normal`}>利润</th>
                </tr>
                <tr>
                  {multi && <th className={th}>店铺</th>}
                  <th className={th}>商品</th>
                  <th className={`${th} ${sep} text-right`}>{head('visitors', '访客')}</th>
                  <th className={`${th} text-right`}>下单人数</th>
                  <th className={`${th} text-right`}>支付人数</th>
                  <th className={`${th} text-right`}>支付件数</th>
                  <th className={`${th} text-right`}>支付金额</th>
                  <th className={`${th} ${sep} text-right`}>下单转化率</th>
                  <th className={`${th} text-right`}>{head('payConv', '支付转化率')}</th>
                  <th className={`${th} ${sep} text-right`}>退款单数</th>
                  <th className={`${th} text-right`}>退款率</th>
                  <th className={`${th} ${sep} text-right`}>{head('combinedProfit', '综合利润')}</th>
                  <th className={`${th} text-right`}>{head('margin', '利润率')}</th>
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={`${r.storeId}-${r.productId}`} className={`border-t border-gray-100 ${r.isLoss ? 'bg-red-50/40' : ''}`}>
                    {multi && <td className={td}>{r.storeName}</td>}
                    <td className={td}>{r.productName ?? r.productId}</td>
                    {r.visitors === null ? (
                      <td className={`${td} ${sep} text-center text-gray-400`} colSpan={5}>
                        暂无流量数据
                      </td>
                    ) : (
                      <>
                        <td className={`${tdNum} ${sep}`}>{r.visitors}</td>
                        <td className={tdNum}>{r.orderBuyers}</td>
                        <td className={tdNum}>{r.paidBuyers}</td>
                        <td className={tdNum}>{r.paidUnits}</td>
                        <td className={tdNum}>
                          <Money v={r.paidAmount} />
                        </td>
                      </>
                    )}
                    <td className={`${tdNum} ${sep}`}>
                      <Pct v={r.orderConv} />
                    </td>
                    <td className={tdNum}>
                      <Pct v={r.payConv} />
                    </td>
                    <td className={`${tdNum} ${sep}`}>{r.refundOrders}</td>
                    <td className={tdNum}>
                      <Pct v={r.refundRate} />
                    </td>
                    <td className={`${tdNum} ${sep}`}>
                      <SignedMoney v={r.combinedProfit} />
                      <LossBadge show={r.isLoss} />
                    </td>
                    <td className={tdNum}>
                      <Pct v={r.margin} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {pages > 1 && (
          <div className="mt-3 flex items-center gap-3 text-sm">
            {f.page > 1 && <a href={link({ page: String(f.page - 1) })}>上一页</a>}
            <span className="text-gray-500">
              第 {f.page} / {pages} 页
            </span>
            {f.page < pages && <a href={link({ page: String(f.page + 1) })}>下一页</a>}
          </div>
        )}
      </Card>
    </DashboardShell>
  );
}
