import type { DashboardContext } from '@pdd-profit/server/dashboard/access.js';
import type { AlertSet } from '@pdd-profit/server/dashboard/types.js';
import { displayLabel } from '@pdd-profit/server/platforms/index.js';
import type { ReactNode } from 'react';
import { AlertStack } from './AlertStack.js';
import { DashboardExtras } from './DashboardExtras.js';
import { FilterBar, type FilterBarProps } from './FilterBar.js';

/**
 * 看板页面框架（006 T021、contracts/pages.md 第 2 节）：导航 → 筛选栏 → 提示区 → 正文 → 页脚「数据更新于」→ 体检入口插槽（007）。
 * Next 的 layout 拿不到 searchParams，所以由各页面用这个组件包住正文。
 */
const TABS = [
  ['breakeven', '保本 ROI'],
  ['overview', '利润总览'],
  ['products', 'SKU 排行'],
  ['stores', '多店汇总'],
  ['funnel', '商品漏斗'],
] as const;

export function DashboardShell({
  ctx,
  active,
  alerts,
  show,
  children,
}: {
  ctx: DashboardContext;
  active: (typeof TABS)[number][0] | 'detail';
  alerts: AlertSet | null;
  show: FilterBarProps['show'];
  children: ReactNode;
}) {
  const f = ctx.filter;
  const keep = new URLSearchParams({
    stores: f.stores === 'all' ? 'all' : f.stores.join(','),
    ...(f.platform !== 'ALL' ? { platform: f.platform } : {}),
    ...(f.preset === 'custom' ? { from: f.from, to: f.to } : { preset: f.preset }),
  }).toString();
  const tabs = TABS.filter(([k]) => k !== 'stores' || ctx.scope.stores.length > 1);
  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-1 border-b border-gray-200 text-sm">
        {tabs.map(([k, label]) => (
          <a key={k} href={`/dashboard/${k}?${keep}`} className={`px-3 py-2 ${active === k ? 'border-b-2 border-gray-900 font-medium' : 'text-gray-500 hover:text-gray-900'}`}>
            {label}
          </a>
        ))}
      </nav>
      <FilterBar
        tenantId={ctx.scope.tenantId}
        stores={ctx.scope.stores.map((s) => ({ id: s.id, name: s.name, platform: s.platform, platformName: displayLabel(s.platform, null), platformLabel: displayLabel(s.platform, s.shopType) }))}
        filter={f}
        show={show}
        visibleDays={ctx.visible.visibleDays}
      />
      {alerts && <AlertStack alerts={alerts} clampedFrom={ctx.clampedFrom} visibleDays={ctx.visible.visibleDays} />}
      {ctx.scope.stores.length === 0 ? (
        <div className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-600">
          还没有绑定店铺。
          <a href="/extension/connect" className="ml-1 text-blue-700 underline">
            安装并连接插件
          </a>
        </div>
      ) : (
        children
      )}
      <footer className="text-xs text-gray-400">
        数据更新于 {alerts?.dataUpdatedAt ? new Date(alerts.dataUpdatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'}
        （金额单位：元；利润为综合利润：已结算订单用实际利润，未结算订单用预估利润）
      </footer>
      <DashboardExtras storeIds={ctx.scope.storeIds} allStores={ctx.filter.stores === 'all'} visibleDays={ctx.visible.visibleDays} />
    </div>
  );
}
