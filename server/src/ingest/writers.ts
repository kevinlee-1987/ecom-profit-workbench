import type { ReportRegistry } from './registry.js';

/**
 * 按报表类型注册写入器（003 T024）。各故事分别注册自己的写入器：
 * ORDER（T036）、BILL / PROMO（T047）、PRODUCT（T050）。
 */
export function registerWriters(registry: ReportRegistry): void {
  void registry;
}
