import { platform } from '../platforms/index.js';
import type { ProfitPlatform } from '../platforms/index.js';

export type { ProfitPlatform } from '../platforms/index.js';

/**
 * 利润计算需要的平台差异（宪章原则 V）：按「平台 + 店铺类型」从平台注册表取（009 research R6）。
 * 每个平台提供费率默认值、退款时可退还的平台费类型、账单原始类型 → FeeKind 的映射（都是【M0 校准】的占位值）。
 */
export function profitPlatform(p: string, shopType: string | null | undefined = null): ProfitPlatform {
  return platform(p).profit(shopType);
}
