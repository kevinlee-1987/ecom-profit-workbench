import { PDD } from './pdd.js';
import { TAOBAO } from './taobao.js';
import type { ReportRegistry } from '../ingest/registry.js';
import type { PlatformDescriptor } from './types.js';

export type { Labeled, PlatformDescriptor, ProfitPlatform } from './types.js';
export { commonFeeLabel } from './common.js';

/**
 * 平台注册表（009 research R2）：平台差异的唯一入口。
 * 服务端认得的平台只有这里登记的；绑定、上传、利润、看板都从这里取。
 */
const REGISTRY = new Map<string, PlatformDescriptor>([
  [PDD.platform, PDD],
  [TAOBAO.platform, TAOBAO],
]);

export function platform(p: string): PlatformDescriptor {
  const d = REGISTRY.get(p);
  if (!d) throw new Error(`没有注册平台 ${p}`);
  return d;
}

export function isPlatform(p: string): boolean {
  return REGISTRY.has(p);
}

export function platforms(): PlatformDescriptor[] {
  return [...REGISTRY.values()];
}

/** 店铺的显示名：只有一种店铺类型的平台用平台名；否则用店铺类型的名称（淘宝 / 天猫） */
export function displayLabel(p: string, shopType: string | null | undefined): string {
  const d = platform(p);
  return (shopType && d.shopTypes.find((t) => t.value === shopType)?.label) || d.label;
}

/** 这个平台是否允许这种店铺类型：有店铺类型的平台必填，没有的平台不能带 */
export function validShopType(p: string, shopType: string | null | undefined): boolean {
  const d = platform(p);
  if (d.shopTypes.length === 0) return shopType === null || shopType === undefined;
  return !!shopType && d.shopTypes.some((t) => t.value === shopType);
}

/** 各平台把自己的报表规格注册到入库的报表注册表（003 组装依赖时调用；M0 前两个平台都还没有规格） */
export function registerPlatformReports(registry: ReportRegistry): void {
  for (const d of REGISTRY.values()) d.registerReports(registry);
}

/** 仅供测试：注册测试平台 */
export function registerTestPlatform(d: PlatformDescriptor): void {
  REGISTRY.set(d.platform, d);
}
