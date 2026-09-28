import { getOrderTrace } from '@pdd-profit/server/dashboard/services/product-rank.js';
import { HttpError } from '@pdd-profit/server/shared/http-error.js';
import { Money, SignedMoney } from '../../../../../../components/dashboard/Num.js';
import { PageState } from '../../../../../../components/dashboard/PageState.js';
import { Card, EmptyState, Kpi, TableWrap, td, tdNum, th } from '../../../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../../../lib/deps.js';
import { EVENT_REASON_LABEL, FEE_KIND_LABEL, label, paramEntries, PROFIT_STATUS_LABEL, SOURCE_LABEL } from '../../../../../../lib/dashboard/labels.js';
import { getDashboardContext, type SearchParams } from '../../../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

interface Component {
  feeKind: string;
  /** 009：按店铺的平台和店铺类型给出的费用项名称 */
  feeLabel?: string;
  basis: string;
  amount: string;
  source: string;
  params: unknown;
}

/** 按费用项合并预估、实际两个口径：成交收入在前，其余按 FEE_KIND_LABEL 的顺序 */
function byFeeKind(list: readonly Component[]) {
  const order = Object.keys(FEE_KIND_LABEL);
  const rows = new Map<string, { estimated?: Component; actual?: Component }>();
  for (const c of list) {
    const r = rows.get(c.feeKind) ?? {};
    if (c.basis === 'ACTUAL') r.actual = c;
    else r.estimated = c;
    rows.set(c.feeKind, r);
  }
  return [...rows.entries()].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
}

/** 一个口径的计算依据：来源，以及参数（中文名：值） */
function Basis({ name, c }: { name: string; c: Component | undefined }) {
  if (!c) return null;
  const params = paramEntries(c.params);
  return (
    <p>
      <span className="text-gray-400">{name}：</span>
      {label(SOURCE_LABEL, c.source)}
      {params.length > 0 && <span className="text-gray-500">（{params.map(([k, v]) => `${k} ${v}`).join('，')}）</span>}
    </p>
  );
}

type Trace = Awaited<ReturnType<typeof getOrderTrace>>;
type Line = Trace['lines'][number];

/** 一行订单（子订单）：成交收入、利润、费用明细、状态变化 */
function LineSection({ line, many }: { line: Line; many: boolean }) {
  const p = line.profit;
  return (
    <section className="space-y-4" data-testid="order-line">
      {many && (
        <h2 className="text-base font-semibold">
          子订单 {line.lineNo} · {line.order.productName ?? line.order.productId} · {line.order.skuSpec ?? line.order.skuId}
        </h2>
      )}
      {p ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi title="成交收入">
              <Money v={p.income} />
            </Kpi>
            <Kpi title="预估利润">
              <SignedMoney v={p.estimatedProfit} />
            </Kpi>
            <Kpi title="实际利润" sub={p.actualProfit === null ? '结算后按账单计算' : undefined}>
              <SignedMoney v={p.actualProfit} />
            </Kpi>
            <Kpi title="利润状态">
              <span className="text-lg">{label(PROFIT_STATUS_LABEL, p.status)}</span>
            </Kpi>
          </div>
          {(p.costMissing || p.promoPending) && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
              {p.costMissing && '这笔订单缺少成本，暂未计入利润，补录成本后自动重算。'}
              {p.promoPending && '推广费待更新，利润暂按不含推广费计算。'}
            </p>
          )}
          <Card title="费用明细">
            <TableWrap>
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th className={th}>项目</th>
                    <th className={`${th} text-right`}>预估</th>
                    <th className={`${th} text-right`}>实际</th>
                    <th className={th}>计算依据</th>
                  </tr>
                </thead>
                <tbody>
                  {byFeeKind(p.components).map(([kind, r]) => (
                    <tr key={kind} className="border-t border-gray-100 align-top">
                      <td className={`${td} font-medium`}>{r.estimated?.feeLabel ?? r.actual?.feeLabel ?? label(FEE_KIND_LABEL, kind)}</td>
                      <td className={tdNum}>
                        <SignedMoney v={r.estimated?.amount} />
                      </td>
                      <td className={tdNum}>
                        <SignedMoney v={r.actual?.amount} />
                      </td>
                      <td className="px-2 py-2.5 text-xs text-gray-700">
                        <Basis name="预估" c={r.estimated} />
                        <Basis name="实际" c={r.actual} />
                      </td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-gray-200 font-medium">
                    <td className={td}>利润</td>
                    <td className={tdNum}>
                      <SignedMoney v={p.estimatedProfit} />
                    </td>
                    <td className={tdNum}>
                      <SignedMoney v={p.actualProfit} />
                    </td>
                    <td />
                  </tr>
                </tbody>
              </table>
            </TableWrap>
          </Card>
        </>
      ) : (
        <EmptyState title="这笔订单还没有利润结果（可能正在计算）" />
      )}
      <Card title="状态变化">
        <ol className="relative space-y-3 border-l border-gray-200 pl-5 text-sm">
          {line.events.map((e, i) => (
            <li key={i} className="relative">
              <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-gray-400 ring-4 ring-white" aria-hidden />
              <p>
                {e.fromStatus ? `${label(PROFIT_STATUS_LABEL, e.fromStatus)} → ` : ''}
                <span className="font-medium">{label(PROFIT_STATUS_LABEL, e.toStatus)}</span>
                <span className="ml-2 text-gray-500">{EVENT_REASON_LABEL[e.reason] ?? e.reason}</span>
              </p>
              <p className="text-xs text-gray-400">{time(e.at)}</p>
            </li>
          ))}
        </ol>
      </Card>
    </section>
  );
}

/**
 * 订单追溯（006 US4、FR-024）：成交收入、每项费用（预估与实际并排、来源和参数）、利润状态和状态变化时间线；用平台订单号便于与平台后台核对。
 * 009：一笔订单有多行（子订单）时逐行显示；费用项名称按店铺的平台和店铺类型显示。
 */
export default async function OrderTracePage({ params, searchParams }: { params: Promise<{ storeId: string; orderNo: string }>; searchParams: Promise<SearchParams> }) {
  const { storeId, orderNo } = await params;
  const no = decodeURIComponent(orderNo);
  const pc = await getDashboardContext('detail', await searchParams, `/dashboard/orders/${storeId}/${orderNo}`, { stores: storeId });
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  let t: Trace;
  try {
    t = await getOrderTrace(profitDeps(), pc.ctx, storeId, no);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return <EmptyState title="订单不存在或无权查看" />;
    throw e;
  }
  const p = t.profit;
  const many = t.lines.length > 1;

  return (
    <div className="space-y-4">
      <p className="text-sm">
        <a href={`/dashboard/products/${storeId}/${encodeURIComponent(t.order.productId)}`} className="text-blue-700 hover:underline">
          ← 返回 {t.order.productName ?? t.order.productId}
        </a>
      </p>
      <div>
        <h1 className="text-xl font-semibold">
          订单 {t.order.orderNo}
          {t.platformLabel && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs font-normal text-gray-600">{t.platformLabel}</span>}
        </h1>
        <p className="mt-1 text-sm text-gray-500">
          {many ? `共 ${t.lines.length} 个商品` : `${t.order.productName ?? t.order.productId} · ${t.order.skuSpec ?? t.order.skuId}`}
          {!many && t.order.merchantCode && ` · 商家编码 ${t.order.merchantCode}`}
          {p && ` · 下单日 ${p.orderBizDate}${p.settlementBizDate ? `，结算日 ${p.settlementBizDate}` : ''}`}
        </p>
      </div>
      {t.lines.map((line) => (
        <LineSection key={line.lineNo} line={line} many={many} />
      ))}
    </div>
  );
}
