import { collectAlerts } from '@pdd-profit/server/dashboard/services/alerts.service.js';
import { getBreakevenView, type BreakevenView } from '@pdd-profit/server/dashboard/services/breakeven-view.js';
import { D, fmtPct } from '@pdd-profit/server/shared/decimal.js';
import { DashboardShell } from '../../../../components/dashboard/DashboardShell.js';
import { ExportButton } from '../../../../components/dashboard/ExportButton.js';
import { LossBadge, Money, Pct, Roi } from '../../../../components/dashboard/Num.js';
import { PageState } from '../../../../components/dashboard/PageState.js';
import { Card, EmptyState, Kpi, TableWrap, td, tdNum, th, wide } from '../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../lib/deps.js';
import { label, PRODUCT_FLAG_LABEL, VERDICT_LABEL } from '../../../../lib/dashboard/labels.js';
import { getDashboardContext, type SearchParams } from '../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

type Plan = BreakevenView['plans'][number];
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });

/** 保本 ROI 看板（006 US1、contracts/pages.md 第 5 节）：只给只读建议，页面上没有任何修改出价、暂停计划的入口（FR-005） */
export default async function BreakevenPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const pc = await getDashboardContext('breakeven', await searchParams, '/dashboard/breakeven');
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  const { ctx } = pc;
  const deps = profitDeps();
  const [v, alerts] = await Promise.all([getBreakevenView(deps, ctx), collectAlerts(deps, ctx)]);
  const multi = ctx.scope.storeIds.length > 1;
  // 所选店铺来自不止一个平台（或店铺类型）时，店铺名后面标出平台（009）
  const multiPlatform = new Set(v.plans.map((p) => p.platformLabel)).size > 1;
  const sortLink = (sort: string) => {
    const p = new URLSearchParams(Object.entries(keepParams(ctx.filter)));
    p.set('sort', sort);
    return `?${p.toString()}`;
  };

  const total = (list: Plan[], pick: (p: Plan) => string | null) => list.reduce((acc, p) => acc.plus(D(pick(p) ?? '0')), D(0));
  const lossSpend = total(v.lossPlans, (p) => p.spend);
  const allSpend = total(v.plans, (p) => p.spend);

  return (
    <DashboardShell ctx={ctx} active="breakeven" alerts={alerts} show={{ window: true, dates: false }}>
      {v.plans.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <Kpi title="亏钱计划" tone={v.lossPlans.length > 0 ? 'loss' : undefined} sub={`共 ${v.plans.length} 个推广计划`}>
            {v.lossPlans.length} 个
          </Kpi>
          <Kpi title="估算亏损合计" tone={v.lossPlans.length > 0 ? 'loss' : undefined} sub={`近 ${v.window} 天，按保本 ROI 估算`}>
            <Money v={total(v.lossPlans, (p) => p.estimatedLoss).toString()} />
          </Kpi>
          <Kpi title="亏钱计划的花费" sub={allSpend.isZero() ? undefined : `占全部推广花费 ${fmtPct(lossSpend.div(allSpend))}`}>
            <Money v={lossSpend.toString()} />
          </Kpi>
        </div>
      )}
      <Card
        title={`亏钱计划（近 ${v.window} 天${v.asOfDate ? `，截至 ${v.asOfDate}` : ''}）`}
        extra={
          <div className="flex items-center gap-2 text-sm">
            <span className="text-gray-500">排序</span>
            <a href={sortLink('estimatedLoss')} className={ctx.filter.sort === 'estimatedLoss' ? 'font-medium' : 'text-blue-700 underline'}>
              估算亏损
            </a>
            <a href={sortLink('lossPer100')} className={ctx.filter.sort === 'lossPer100' ? 'font-medium' : 'text-blue-700 underline'}>
              每 100 元亏损
            </a>
            <ExportButton view="loss-plans" filter={ctx.filter} />
          </div>
        }
      >
        {v.lossPlans.length === 0 ? (
          <EmptyState title={v.plans.length === 0 ? '所选统计期内没有推广数据' : '没有亏钱的推广计划'} />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {v.lossPlans.map((p) => (
              <LossPlanCard key={`${p.storeId}-${p.planId}`} p={p} multi={multi} multiPlatform={multiPlatform} />
            ))}
          </div>
        )}
      </Card>

      <Card title="全部推广计划">
        <TableWrap>
          <table className="w-full text-sm">
            <thead>
              <tr>
                {multi && <th className={th}>店铺</th>}
                <th className={th}>计划</th>
                <th className={`${th} ${wide}`}>类型</th>
                <th className={`${th} ${wide} text-right`}>花费</th>
                <th className={`${th} ${wide} text-right`}>成交额</th>
                <th className={`${th} text-right`}>实际 ROI</th>
                <th className={`${th} text-right`}>保本 ROI</th>
                <th className={th}>判断</th>
              </tr>
            </thead>
            <tbody>
              {v.plans.map((p) => (
                <tr key={`${p.storeId}-${p.planId}`} className="border-t border-gray-100 align-top">
                  {multi && <td className={td}>{p.storeName}</td>}
                  <td className={td}>
                    <details>
                      <summary className="cursor-pointer">{p.planName}</summary>
                      <PlanProducts detail={p.productDetail} />
                    </details>
                  </td>
                  <td className={`${td} ${wide}`}>{p.planTypeLabel}</td>
                  <td className={`${tdNum} ${wide}`}>
                    <Money v={p.spend} />
                  </td>
                  <td className={`${tdNum} ${wide}`}>
                    <Money v={p.gmv} />
                  </td>
                  <td className={tdNum}>
                    <Roi v={p.actualRoi} />
                  </td>
                  <td className={tdNum}>
                    <Roi v={p.breakevenRoi} />
                  </td>
                  <td className={`${td} ${p.verdict === 'LOSS' || p.verdict === 'SPEND_NO_SALES' ? 'text-red-600' : ''}`}>{label(VERDICT_LABEL, p.verdict)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Card>

      <Card title="商品保本 ROI">
        <TableWrap>
          <table className="w-full text-sm">
            <thead>
              <tr>
                {multi && <th className={th}>店铺</th>}
                <th className={th}>商品</th>
                <th className={`${th} text-right`}>推广前利润率</th>
                <th className={`${th} text-right`}>保本 ROI</th>
                <th className={`${th} ${wide}`}>说明</th>
              </tr>
            </thead>
            <tbody>
              {v.products.map((p) => (
                <tr key={`${p.storeId}-${p.productId}`} className="border-t border-gray-100">
                  {multi && <td className={td}>{p.storeName}</td>}
                  <td className={td}>{p.productName ?? p.productId}</td>
                  <td className={tdNum}>
                    <Pct v={p.prePromoMargin} />
                  </td>
                  <td className={tdNum}>
                    <Roi v={p.breakevenRoi} />
                  </td>
                  <td className={`${td} ${wide} text-gray-500`}>
                    {label(PRODUCT_FLAG_LABEL, p.flag)}
                    {p.effectiveWindowDays !== v.window && `（样本不足，按近 ${p.effectiveWindowDays} 天计算）`}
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

/** 当前筛选条件 → URL 参数（排序链接用） */
function keepParams(f: { stores: 'all' | string[]; platform: string; window: number }): Record<string, string> {
  return { stores: f.stores === 'all' ? 'all' : f.stores.join(','), ...(f.platform !== 'ALL' ? { platform: f.platform } : {}), window: String(f.window) };
}

function LossPlanCard({ p, multi, multiPlatform }: { p: Plan; multi: boolean; multiPlatform: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-red-200 bg-red-50/40 p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            {p.planName}
            <LossBadge />
          </p>
          <p className="text-xs text-gray-500">
            {multi && `${p.storeName}${multiPlatform ? `（${p.platformLabel}）` : ''} · `}
            {p.planTypeLabel}
          </p>
        </div>
        <div className="text-right">
          <p className="text-xs text-gray-500">估算亏损</p>
          <p className="text-lg font-semibold text-red-600">
            <Money v={p.estimatedLoss} />
          </p>
        </div>
      </div>
      <p>
        实际 ROI <Roi v={p.actualRoi} /> ｜ 保本 ROI <Roi v={p.breakevenRoi} /> ｜ 每 100 元花费亏 <Money v={p.lossPer100} />
      </p>
      <p className="font-medium">
        {p.verdict === 'SPEND_NO_SALES'
          ? '有花费无成交（全亏）'
          : p.lossWithoutPromo
            ? '不推广也亏损，请先检查成本和售价'
            : p.suggestedMinRoi
              ? (
                  <>
                    建议将目标 ROI 调至不低于 <Roi v={p.suggestedMinRoi} />
                  </>
                )
              : label(VERDICT_LABEL, p.verdict)}
      </p>
      {p.realtime && (
        <p className="self-end text-xs text-gray-500">
          今日实时：花费 <Money v={p.realtime.spend} />，成交 <Money v={p.realtime.gmv} />（{hhmm(p.realtime.capturedAt)}，不计入利润）
        </p>
      )}
    </div>
  );
}

function PlanProducts({ detail }: { detail: unknown }) {
  const list = Array.isArray(detail) ? (detail as Array<{ productId: string; spend: string; gmv: string; gmvShare: string; breakevenRoi?: string | null; flag: string }>) : [];
  if (list.length === 0) return <p className="mt-1 text-xs text-gray-400">没有商品明细</p>;
  return (
    <table className="mt-1 text-xs">
      <tbody>
        {list.map((d) => (
          <tr key={d.productId}>
            <td className="pr-3">{d.productId}</td>
            <td className="pr-3">
              花费 <Money v={d.spend} />
            </td>
            <td className="pr-3">
              成交占比 <Pct v={d.gmvShare} />
            </td>
            <td>
              保本 ROI <Roi v={d.breakevenRoi ?? null} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
