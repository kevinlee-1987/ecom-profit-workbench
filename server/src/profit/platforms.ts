import { mapBillType } from '../adapters/pdd/bill-type-map.js';
import { PDD_FEE_DEFAULTS, PDD_REFUNDABLE_FEE_KINDS } from '../adapters/pdd/fee-defaults.js';
import type { FeeRuleInput } from './core/schemas.js';
import type { FeeKind } from './core/types.js';

/**
 * 利润计算需要的平台差异（宪章原则 V：新增平台 = 新增适配器 + 注册，业务里不写平台 if-else）。
 * 每个平台提供：费率默认值、退款时可退还的平台费类型、账单原始类型 → FeeKind 的映射（都是【M0 校准】的占位值）。
 */
export interface ProfitPlatform {
  feeDefaults: readonly FeeRuleInput[];
  refundableFeeKinds: readonly FeeKind[];
  mapBillType(rawType: string): { feeKind: FeeKind; unmapped: boolean };
}

const PLATFORMS = new Map<string, ProfitPlatform>([
  ['PDD', { feeDefaults: PDD_FEE_DEFAULTS, refundableFeeKinds: PDD_REFUNDABLE_FEE_KINDS, mapBillType }],
]);

export function profitPlatform(platform: string): ProfitPlatform {
  const p = PLATFORMS.get(platform);
  if (!p) throw new Error(`没有注册平台 ${platform} 的利润适配器`);
  return p;
}

/** 仅供测试：注册测试平台 */
export function registerProfitPlatform(platform: string, p: ProfitPlatform): void {
  PLATFORMS.set(platform, p);
}
