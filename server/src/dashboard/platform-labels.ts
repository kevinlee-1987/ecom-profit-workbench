import { commonFeeLabel, displayLabel, platform } from '../platforms/index.js';
import { FEE_KINDS } from '../profit/core/types.js';

/**
 * 看板上按平台显示的名称（009 research R10）：店铺的平台标识（拼多多 / 淘宝 / 天猫），以及费用项名称。
 * 费用项名称按店铺的「平台 + 店铺类型」取；所选店铺的平台或店铺类型不一样时用通用名称。
 */
export interface StorePlatform {
  platform: string;
  shopType: string | null;
}

export const platformLabelOf = (s: StorePlatform): string => displayLabel(s.platform, s.shopType);

export function feeLabelsFor(stores: readonly StorePlatform[]): Record<string, string> {
  const [only] = stores;
  const same = only !== undefined && stores.every((s) => s.platform === only.platform && (s.shopType ?? null) === (only.shopType ?? null));
  return Object.fromEntries(FEE_KINDS.map((k) => [k, same ? platform(only.platform).feeLabel(k, only.shopType) : commonFeeLabel(k)]));
}
