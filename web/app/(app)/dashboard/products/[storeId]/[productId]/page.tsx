import { getProductDrilldown } from '@pdd-profit/server/dashboard/services/product-rank.js';
import { DashboardShell } from '../../../../../../components/dashboard/DashboardShell.js';
import { LossBadge, Money, Pct, SignedMoney } from '../../../../../../components/dashboard/Num.js';
import { PageState } from '../../../../../../components/dashboard/PageState.js';
import { Card, TableWrap, td, tdNum, th } from '../../../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../../../lib/deps.js';
import { label, PROFIT_STATUS_LABEL } from '../../../../../../lib/dashboard/labels.js';
import { getDashboardContext, type SearchParams } from '../../../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

/** 商品下钻（006 US4）：SKU 汇总 + 订单列表；订单进入追溯页 */
export default async function ProductDetailPage({ params, searchParams }: { params: Promise<{ storeId: string; productId: string }>; searchParams: Promise<SearchParams> }) {
  const { storeId, productId } = await params;
  const pid = decodeURIComponent(productId);
  const pc = await getDashboardContext('detail', await searchParams, `/dashboard/products/${storeId}/${productId}`, { stores: storeId });
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  const { ctx } = pc;
  const d = await getProductDrilldown(profitDeps(), ctx, storeId, pid);

  return (
    <DashboardShell ctx={ctx} active="detail" alerts={null} show={{ basis: true }}>
      <p className="text-sm">
        <a href={`/dashboard/products?${new URLSearchParams({ stores: 'all', from: ctx.filter.from, to: ctx.filter.to, basis: ctx.filter.basis }).toString()}`} className="text-blue-700 hover:underline">
          ← 返回 SKU 排行
        </a>
      </p>
      <Card title={`${d.productName ?? pid}（商品 ID ${pid}）`}>
        <TableWrap>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>SKU</th>
                <th className={th}>商家编码</th>
                <th className={`${th} text-right`}>销售额</th>
                <th className={`${th} text-right`}>综合利润</th>
                <th className={`${th} text-right`}>利润率</th>
                <th className={`${th} text-right`}>订单数</th>
              </tr>
            </thead>
            <tbody>
              {d.skus.map((s) => (
                <tr key={s.skuId} className="border-t border-gray-100">
                  <td className={td}>{s.skuSpec ?? s.skuId}</td>
                  <td className={`${td} text-gray-500`}>{s.merchantCode ?? '—'}</td>
                  <td className={tdNum}>
                    <Money v={s.income} />
                  </td>
                  <td className={tdNum}>
                    <SignedMoney v={s.combinedProfit} />
                    <LossBadge show={s.isLoss} />
                  </td>
                  <td className={tdNum}>
                    <Pct v={s.margin} />
                  </td>
                  <td className={tdNum}>
                    {s.orderCount}
                    {s.costMissingCount > 0 && <span className="ml-1 text-xs text-amber-700">（{s.costMissingCount} 单缺成本）</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>
      <Card title={`订单（${d.orders.total} 笔）`}>
        <TableWrap>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>订单号</th>
                <th className={th}>下单日</th>
                <th className={th}>状态</th>
                <th className={`${th} text-right`}>成交收入</th>
                <th className={`${th} text-right`}>预估利润</th>
                <th className={`${th} text-right`}>实际利润</th>
              </tr>
            </thead>
            <tbody>
              {d.orders.items.map((o) => (
                <tr key={o.orderId} className="border-t border-gray-100">
                  <td className={td}>
                    <a className="text-blue-700 underline" href={`/dashboard/orders/${storeId}/${encodeURIComponent(o.orderNo)}`}>
                      {o.orderNo}
                    </a>
                    {o.costMissing && <span className="ml-1 text-xs text-amber-700">缺成本</span>}
                  </td>
                  <td className={td}>{o.orderBizDate}</td>
                  <td className={td}>{label(PROFIT_STATUS_LABEL, o.status)}</td>
                  <td className={tdNum}>
                    <Money v={o.income} />
                  </td>
                  <td className={tdNum}>
                    <SignedMoney v={o.estimatedProfit} />
                  </td>
                  <td className={tdNum}>
                    <SignedMoney v={o.actualProfit} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>
    </DashboardShell>
  );
}
