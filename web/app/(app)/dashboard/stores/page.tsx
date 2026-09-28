import { collectAlerts } from '@pdd-profit/server/dashboard/services/alerts.service.js';
import { getStoresOverview } from '@pdd-profit/server/dashboard/services/stores-overview.js';
import { DashboardShell } from '../../../../components/dashboard/DashboardShell.js';
import { Money, Pct, SignedMoney } from '../../../../components/dashboard/Num.js';
import { PageState } from '../../../../components/dashboard/PageState.js';
import { Card, TableWrap, td, tdNum, th } from '../../../../components/dashboard/States.js';
import { profitDeps } from '../../../../lib/deps.js';
import { getDashboardContext, type SearchParams } from '../../../../lib/dashboard/page-context.js';

export const dynamic = 'force-dynamic';

/** 多店汇总（006 US5、contracts/pages.md 第 8 节）：每店一行 + 合计行；点店名切到该店的利润总览 */
export default async function StoresPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const pc = await getDashboardContext('stores', sp, '/dashboard/stores');
  if (pc.state !== 'ok') return <PageState pc={pc} />;
  const { ctx } = pc;
  const deps = profitDeps();
  const [v, alerts] = await Promise.all([getStoresOverview(deps, ctx), collectAlerts(deps, ctx)]);
  const f = ctx.filter;
  const range: Record<string, string> = f.preset === 'custom' ? { from: f.from, to: f.to } : { preset: f.preset };
  const sortLink = (key: string) => `?${new URLSearchParams({ ...(typeof sp.stores === 'string' ? { stores: sp.stores } : {}), ...(f.platform !== 'ALL' ? { platform: f.platform } : {}), ...range, basis: f.basis, sort: key, order: f.sort === key && f.order === 'desc' ? 'asc' : 'desc' }).toString()}`;
  const head = (key: string, text: string) => (
    <a href={sortLink(key)} className={f.sort === key ? 'font-medium text-gray-900' : 'text-blue-700'}>
      {text}
      {f.sort === key ? (f.order === 'desc' ? ' ↓' : ' ↑') : ''}
    </a>
  );
  const status = (r: (typeof v.rows)[number]) =>
    r.syncPaused ? <span className="text-amber-700">⏸ 已暂停</span> : r.syncStale ? <span className="text-red-600">⚠ 超过 24 小时</span> : r.firstSyncPending ? <span className="text-gray-500">⏳ 首次同步中</span> : <span className="text-green-700">✓ 正常</span>;

  // 店铺来自不止一个平台（或店铺类型）时标出平台（009）
  const multiPlatform = new Set(v.rows.map((r) => r.platformLabel)).size > 1;

  return (
    <DashboardShell ctx={ctx} active="stores" alerts={alerts} show={{ basis: true }}>
      <Card title={`多店汇总（亏钱计划按近 ${f.window} 天统计）`}>
        <TableWrap>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={th}>店铺</th>
                <th className={`${th} text-right`}>{head('income', '销售额')}</th>
                <th className={`${th} text-right`}>{head('combinedProfit', '综合利润')}</th>
                <th className={`${th} text-right`}>{head('margin', '利润率')}</th>
                <th className={`${th} text-right`}>{head('lossPlanCount', '亏钱计划')}</th>
                <th className={th}>同步</th>
              </tr>
            </thead>
            <tbody>
              {v.rows.map((r) => (
                <tr key={r.storeId} className="border-t border-gray-100">
                  <td className={td}>
                    <a className="text-blue-700 underline" href={`/dashboard/overview?${new URLSearchParams({ stores: r.storeId, ...range }).toString()}`}>
                      {r.storeName}
                    </a>
                    {multiPlatform && <span className="ml-1 rounded bg-gray-100 px-1 text-xs text-gray-600">{r.platformLabel}</span>}
                  </td>
                  <td className={tdNum}>
                    <Money v={r.income} />
                  </td>
                  <td className={tdNum}>
                    <SignedMoney v={r.combinedProfit} />
                  </td>
                  <td className={tdNum}>
                    <Pct v={r.margin} />
                  </td>
                  <td className={`${tdNum} ${r.lossPlanCount > 0 ? 'text-red-600' : ''}`}>{r.lossPlanCount}</td>
                  <td className={td}>{status(r)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-gray-200 font-medium">
                <td className={td}>合计</td>
                <td className={tdNum}>
                  <Money v={v.totals.income} />
                </td>
                <td className={tdNum}>
                  <SignedMoney v={v.totals.combinedProfit} />
                </td>
                <td className={tdNum}>
                  <Pct v={v.totals.margin} />
                </td>
                <td className={tdNum}>{v.totals.lossPlanCount}</td>
                <td className={td} />
              </tr>
            </tbody>
          </table>
        </TableWrap>
      </Card>
    </DashboardShell>
  );
}
