import { mapBillType } from '../adapters/pdd/bill-type-map.js';
import { PDD_FEE_DEFAULTS, PDD_REFUNDABLE_FEE_KINDS } from '../adapters/pdd/fee-defaults.js';
import { commonFeeLabel } from './common.js';
import type { PlatformDescriptor, ProfitPlatform } from './types.js';

const PROFIT: ProfitPlatform = { feeDefaults: PDD_FEE_DEFAULTS, refundableFeeKinds: PDD_REFUNDABLE_FEE_KINDS, mapBillType };

const SUB_KIND_LABELS: Readonly<Record<string, string>> = {
  FUND_DETAIL: '资金明细',
  RECONCILIATION: '对账单',
  FULL_SITE: '全站推广',
  SEARCH: '搜索推广',
  SCENE: '场景推广',
};

/** 拼多多：只有一种店铺；报表规格等 M0（003 T033、T044、T045、T049） */
export const PDD: PlatformDescriptor = {
  platform: 'PDD',
  label: '拼多多',
  shopTypes: [],
  subKinds: { ORDER: [], BILL: ['FUND_DETAIL', 'RECONCILIATION'], PROMO: ['FULL_SITE', 'SEARCH', 'SCENE'], PRODUCT: [] },
  subKindLabel: (s) => SUB_KIND_LABELS[s],
  planTypes: [
    { value: 'FULL_SITE', label: '全站推广' },
    { value: 'SEARCH', label: '搜索推广' },
    { value: 'SCENE', label: '场景推广' },
  ],
  profit: () => PROFIT,
  feeLabel: (feeKind) => commonFeeLabel(feeKind),
  registerReports: () => undefined,
};
