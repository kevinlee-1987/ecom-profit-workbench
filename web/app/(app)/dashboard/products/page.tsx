import { collectAlerts } from '@pdd-profit/server/dashboard/services/alerts.service.js';
import { D, fmtMoney, fmtPct } from '@pdd-profit/server/shared/decimal.js';
import { getProductRank, type ProductRankView } from '@pdd-profit/server/dashboard/services/product-rank.js';
import { DashboardShell } from '../../../../components/dashboard/DashboardShell.js';
import { ExportButton } from '../../../../components/dashboard/ExportButton.js';
import { LossBadge, Money, Pct, SignedMoney } from '../../../../components/dashboard/Num.js';
import { PageState } from '../../../../components/dashboard/PageState.js';
import { Card, EmptyState, Kpi, TableWrap, td, tdNum, th } from '../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../lib/deps.js';
import { getDashboardContext, type SearchParams } from '../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

const fmtMoneyText = (v: string) => fmtMoney(D(v));

type Row = ProductRankView['rows'][number];

/** SKU 利润排行（006 US4、contracts/pages.md 第 7 节）：按综合利润或利润率排序，亏损标红；成本缺失的商品单独一组 */
export default async function ProductsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const pc = await getDashboardContext('products', sp, '/dashboard/products');
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  const { ctx } = pc;
  const deps = profitDeps();
  const [r, alerts] = await Promise.all([getProductRank(deps, ctx), collectAlerts(deps, ctx)]);
  const f = ctx.filter;
  const multi = ctx.scope.storeIds.length > 1;
  const link = (patch: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (typeof v === 'string') p.set(k, v);
    for (const [k, v] of Object.entries(patch)) p.set(k, v);
    return `?${p.toString()}`;
  };
  const sortHead = (key: string, text: string) => {
    const on = f.sort === key;
    const next = on && f.order === 'desc' ? 'asc' : 'desc';
    return (
      <a href={link({ sort: key, order: next, page: '1' })} className={on ? 'font-medium text-gray-900' : 'text-blue-700'}>
        {text}
        {on ? (f.order === 'desc' ? ' ↓' : ' ↑') : ''}
      </a>
    );
  };
  const pages = Math.max(1, Math.ceil(r.total / f.pageSize));
  const detail = (x: Row) => `/dashboard/products/${x.storeId}/${encodeURIComponent(x.productId)}?${new URLSearchParams({ from: f.from, to: f.to, basis: f.basis }).toString()}`;

  return (
    <DashboardShell ctx={ctx} active="products" alerts={alerts} show={{ basis: true }}>
      {r.summary.productCount > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <Kpi title="参与排行的商品" sub={r.costMissing.length > 0 ? `另有 ${r.costMissing.length} 个商品缺成本，未参与排行` : f.q ? `搜索「${f.q}」的结果` : undefined}>
            {r.summary.productCount} 个
          </Kpi>
          <Kpi title="亏损商品" tone={r.summary.lossCount > 0 ? 'loss' : undefined}>
            {r.summary.lossCount} 个
          </Kpi>
          <Kpi
            title="亏损合计"
            tone={r.summary.lossCount > 0 ? 'loss' : undefined}
            sub={r.summary.lossCount > 0 ? `这些商品销售额 ${fmtMoneyText(r.summary.lossIncome)}，利润率 ${r.summary.lossMargin === null ? '—' : fmtPct(D(r.summary.lossMargin))}` : undefined}
          >
            <SignedMoney v={r.summary.lossProfit} />
          </Kpi>
        </div>
      )}
      <Card
        title={`商品利润排行（${r.total} 个商品）`}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <form className="flex gap-1">
              {Object.entries(sp).map(([k, v]) => (typeof v === 'string' && k !== 'q' && k !== 'page' ? <input key={k} type="hidden" name={k} value={v} /> : null))}
              <input name="q" defaultValue={f.q ?? ''} placeholder="商品名称 / 商品 ID / 商家编码" className="w-56 rounded border border-gray-300 px-2 py-1 text-sm" />
              <button className="rounded bg-gray-900 px-2 py-1 text-sm text-white">搜索</button>
            </form>
            <ExportButton view="products" filter={f} />
          </div>
        }
      >
        {r.rows.length === 0 ? (
          <EmptyState title={f.q ? '没有匹配的商品' : '所选时间内没有订单'} />
        ) : (
          <TableWrap>
            <table className="w-full text-sm">
              <thead>
                <tr>
                  {multi && <th className={th}>店铺</th>}
                  <th className={th}>商品</th>
                  <th className={`${th} text-right`}>{sortHead('income', '销售额')}</th>
                  <th className={`${th} text-right`}>{sortHead('combinedProfit', '综合利润')}</th>
                  <th className={`${th} text-right`}>{sortHead('margin', '利润率')}</th>
                  <th className={`${th} text-right`}>订单数</th>
                  <th className={`${th} text-right`}>预估 / 实际</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((x) => (
                  <tr key={`${x.storeId}-${x.productId}`} className={`border-t border-gray-100 ${x.isLoss ? 'bg-red-50/50' : ''}`}>
                    {multi && <td className={td}>{x.storeName}</td>}
                    <td className={td}>
                      <a href={detail(x)} className="text-blue-700 underline">
                        {x.productName ?? x.productId}
                      </a>
                      <LossBadge show={x.isLoss} />
                    </td>
                    <td className={tdNum}>
                      <Money v={x.income} />
                    </td>
                    <td className={tdNum}>
                      <SignedMoney v={x.combinedProfit} />
                    </td>
                    <td className={tdNum}>
                      <Pct v={x.margin} />
                    </td>
                    <td className={tdNum}>{x.orderCount}</td>
                    <td className={`${tdNum} text-gray-500`}>
                      <SignedMoney v={x.estimatedProfit} /> / <SignedMoney v={x.actualProfit} />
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

      {r.costMissing.length > 0 && (
        <Card
          title={`成本缺失（${r.costMissing.length} 个商品，未计入利润）`}
          extra={
            ctx.scope.canWrite.cost ? (
              <a href="/costs/missing" className="text-sm text-blue-700 underline">
                去补录成本
              </a>
            ) : (
              <span className="text-sm text-gray-500">请联系管理员补录</span>
            )
          }
        >
          <TableWrap>
            <table className="w-full text-sm">
              <tbody>
                {r.costMissing.map((x) => (
                  <tr key={`${x.storeId}-${x.productId}`} className="border-t border-gray-100">
                    {multi && <td className={td}>{x.storeName}</td>}
                    <td className={td}>{x.productName ?? x.productId}</td>
                    <td className={tdNum}>
                      <Money v={x.income} />
                    </td>
                    <td className={tdNum}>{x.orderCount} 单</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      )}
    </DashboardShell>
  );
}
