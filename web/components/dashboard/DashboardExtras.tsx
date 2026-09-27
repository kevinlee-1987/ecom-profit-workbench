import { DiagnoseEntry } from '../diagnosis/DiagnoseEntry.js';

/**
 * 体检入口插槽（006 T068、contracts/pages.md 第 2 节第 5 项）：挂载 007 的 DiagnoseEntry，使用筛选栏当前选中的店铺。
 */
export function DashboardExtras({ storeIds, allStores, visibleDays }: { storeIds: readonly string[]; allStores: boolean; visibleDays: number | null }) {
  if (storeIds.length === 0) return null;
  return <DiagnoseEntry storeIds={storeIds} allStores={allStores} visibleDays={visibleDays} />;
}
