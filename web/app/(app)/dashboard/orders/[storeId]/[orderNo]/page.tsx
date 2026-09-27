import { getOrderTrace } from '@pdd-profit/server/dashboard/services/product-rank.js';
import { HttpError } from '@pdd-profit/server/shared/http-error.js';
import { SignedMoney } from '../../../../../../components/dashboard/Num.js';
import { PageState } from '../../../../../../components/dashboard/PageState.js';
import { Card, EmptyState, TableWrap, td, tdNum, th } from '../../../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../../../lib/deps.js';
import { BASIS_LABEL, FEE_KIND_LABEL, label, PROFIT_STATUS_LABEL, SOURCE_LABEL } from '../../../../../../lib/dashboard/labels.js';
import { getDashboardContext, type SearchParams } from '../../../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

/** 参数（费率、成本键等）用「键 = 值」列出 */
function Params({ v }: { v: unknown }) {
  if (!v || typeof v !== 'object') return null;
  const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null && x !== undefined && x !== '');
  if (entries.length === 0) return null;
  return <span className="text-xs text-gray-500">{entries.map(([k, x]) => `${k} = ${typeof x === 'object' ? JSON.stringify(x) : String(x)}`).join('；')}</span>;
}

/** 订单追溯（006 US4、FR-024）：成交收入、每项费用（金额、来源、参数）、利润状态和状态变化时间线；用平台订单号便于与拼多多后台核对 */
export default async function OrderTracePage({ params, searchParams }: { params: Promise<{ storeId: string; orderNo: string }>; searchParams: Promise<SearchParams> }) {
  const { storeId, orderNo } = await params;
  const no = decodeURIComponent(orderNo);
  const pc = await getDashboardContext('detail', await searchParams, `/dashboard/orders/${storeId}/${orderNo}`, { stores: storeId });
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  let t;
  try {
    t = await getOrderTrace(profitDeps(), pc.ctx, storeId, no);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return <EmptyState title="订单不存在或无权查看" />;
    throw e;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <a href="/dashboard/products" className="text-blue-700 underline">
          ← 返回排行
        </a>
      </p>
      <Card title={`订单 ${t.order.orderNo}`}>
        <div className="grid gap-1 text-sm md:grid-cols-2">
          <p>商品：{t.order.productName ?? t.order.productId}</p>
          <p>SKU：{t.order.skuSpec ?? t.order.skuId}</p>
          <p>商家编码：{t.order.merchantCode ?? '—'}</p>
          {t.profit && (
            <>
              <p>
                利润状态：{label(PROFIT_STATUS_LABEL, t.profit.status)}
                {t.profit.costMissing && <span className="ml-1 text-amber-700">（缺成本，未计入利润）</span>}
                {t.profit.promoPending && <span className="ml-1 text-amber-700">（推广费待更新）</span>}
              </p>
              <p>
                下单日 {t.profit.orderBizDate}
                {t.profit.settlementBizDate && `，结算日 ${t.profit.settlementBizDate}`}
              </p>
              <p>
                预估利润 <SignedMoney v={t.profit.estimatedProfit} />
                <span className="ml-4">实际利润</span> <SignedMoney v={t.profit.actualProfit} />
              </p>
            </>
          )}
        </div>
      </Card>
      {t.profit ? (
        <Card title="费用明细">
          <TableWrap>
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className={th}>项目</th>
                  <th className={th}>口径</th>
                  <th className={`${th} text-right`}>金额</th>
                  <th className={th}>来源</th>
                  <th className={th}>参数</th>
                </tr>
              </thead>
              <tbody>
                {t.profit.components.map((c) => (
                  <tr key={`${c.basis}-${c.feeKind}`} className="border-t border-gray-100">
                    <td className={td}>{label(FEE_KIND_LABEL, c.feeKind)}</td>
                    <td className={td}>{label(BASIS_LABEL, c.basis)}</td>
                    <td className={tdNum}>
                      <SignedMoney v={c.amount} />
                    </td>
                    <td className={td}>{label(SOURCE_LABEL, c.source)}</td>
                    <td className="px-2 py-2">
                      <Params v={c.params} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      ) : (
        <EmptyState title="这笔订单还没有利润结果（可能正在计算）" />
      )}
      <Card title="状态变化">
        <ol className="space-y-1 text-sm">
          {t.events.map((e, i) => (
            <li key={i}>
              <span className="mr-3 text-gray-500">{time(e.at)}</span>
              {e.fromStatus ? `${label(PROFIT_STATUS_LABEL, e.fromStatus)} → ` : ''}
              {label(PROFIT_STATUS_LABEL, e.toStatus)}
              <span className="ml-2 text-xs text-gray-400">{e.reason}</span>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
