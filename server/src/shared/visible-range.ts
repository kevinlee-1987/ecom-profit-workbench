import { registerStub } from './stubs.js';
import type { TenantScope } from './tenant/scope.js';

/**
 * 套餐允许查看的数据范围（001 FR-023、006 research R7）：visibleFrom 为北京时间 YYYY-MM-DD，null 表示不限；
 * visibleDays 为可查看天数（保本 ROI 统计期不能超过它）。每次请求都重新读取，套餐变更后立即生效。
 * 正式实现为 tenancy/visible-from.ts 的 PlanVisibleRangeProvider。
 */
export interface VisibleRange {
  visibleFrom: string | null;
  visibleDays: number | null;
}

export interface VisibleRangeProvider {
  get(scope: TenantScope): Promise<VisibleRange>;
}

/** 替身：不限范围。只用于测试中与套餐无关的场景；生产环境启动检查会拒绝 */
export class UnlimitedVisibleRange implements VisibleRangeProvider {
  constructor() {
    registerStub('UnlimitedVisibleRange');
  }

  get(): Promise<VisibleRange> {
    return Promise.resolve({ visibleFrom: null, visibleDays: null });
  }
}
