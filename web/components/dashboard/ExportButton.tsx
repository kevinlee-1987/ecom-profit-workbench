import { filterToParams } from '@pdd-profit/server/dashboard/filter.js';
import type { DashboardFilter } from '@pdd-profit/server/dashboard/types.js';

/** 导出按钮（006 T027）：带上当前筛选条件，直接下载 xlsx */
export function ExportButton({ view, filter }: { view: 'overview' | 'products' | 'loss-plans'; filter: DashboardFilter }) {
  const p = filterToParams(filter);
  p.set('view', view);
  p.set('sort', filter.sort);
  p.set('order', filter.order);
  if (filter.q) p.set('q', filter.q);
  return (
    <a href={`/api/dashboard/export?${p.toString()}`} className="rounded border border-gray-300 px-3 py-1 text-sm hover:bg-gray-50">
      导出 Excel
    </a>
  );
}
