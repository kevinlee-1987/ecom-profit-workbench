import { commonFeeLabel } from './common.js';
import type { PlatformDescriptor, ProfitPlatform } from './types.js';

/**
 * 淘宝平台：店铺类型分淘宝店、天猫店（009 spec Clarifications）。
 *
 * 【M0 校准】淘宝版 M0 之前，下面都是占位（009 T035 填写）：
 * - 子类、计划类型：空
 * - 利润口径：没有默认费率，账单类型一律归入「未匹配流水」，退款时不退还任何平台费
 * - 费用项名称：先用通用名称
 * - 报表规格：不注册
 * 占位的目的只是让淘宝测试店能走完入库、利润计算和看板；不得在卖家可见的界面上表述为已校准（宪章原则 VI）。
 */
const PLACEHOLDER_PROFIT: ProfitPlatform = {
  feeDefaults: [],
  refundableFeeKinds: [],
  mapBillType: () => ({ feeKind: 'OTHER', unmapped: true }),
};

export const TAOBAO: PlatformDescriptor = {
  platform: 'TAOBAO',
  label: '淘宝',
  shopTypes: [
    { value: 'TAOBAO', label: '淘宝' },
    { value: 'TMALL', label: '天猫' },
  ],
  subKinds: { ORDER: [], BILL: [], PROMO: [], PRODUCT: [] },
  subKindLabel: () => undefined,
  planTypes: [],
  profit: () => PLACEHOLDER_PROFIT,
  feeLabel: (feeKind) => commonFeeLabel(feeKind),
  registerReports: () => undefined,
};
