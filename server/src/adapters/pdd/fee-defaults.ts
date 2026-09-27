/**
 * 拼多多平台费用的默认规则（research R9，data-model B1）。
 *
 * 【M0 校准】以下数值都是 M0 前的占位值，必须用 M0 卖家的真实账单校准后再修改本文件和 fixture：
 * - 技术服务费：成交额 × 0.6%（拼多多公开的费率，需用账单确认口径）
 * - 类目扣点：0，可由租户按类目覆盖
 * - 运费险：按单固定金额，占位值 0；真实金额因店铺和类目而异
 *
 * 默认规则不入库，所有入库的表都保留 tenantId（宪章原则 II）。
 * 在面向卖家的界面中不得把这些值表述为已校准（宪章 2.0.0 原则 VI）。
 */
import { parseFeeRule, type FeeRuleInput } from '../../profit/core/schemas.js';

/** 为 false 表示仍是 M0 前的占位值；校准后改为 true */
export const PDD_FEE_DEFAULTS_CALIBRATED = false;

export const PDD_FEE_DEFAULTS: readonly FeeRuleInput[] = [
  {
    id: 'pdd-default:TECH_SERVICE:2026-01-01',
    origin: 'DEFAULT',
    platform: 'PDD',
    storeId: null,
    categoryId: null,
    feeKind: 'TECH_SERVICE',
    method: 'RATE_OF_INCOME',
    value: '0.006',
    effectiveFrom: '2026-01-01T00:00:00+08:00',
  },
  {
    id: 'pdd-default:COMMISSION:2026-01-01',
    origin: 'DEFAULT',
    platform: 'PDD',
    storeId: null,
    categoryId: null,
    feeKind: 'COMMISSION',
    method: 'RATE_OF_INCOME',
    value: '0',
    effectiveFrom: '2026-01-01T00:00:00+08:00',
  },
  {
    id: 'pdd-default:SHIPPING_INSURANCE:2026-01-01',
    origin: 'DEFAULT',
    platform: 'PDD',
    storeId: null,
    categoryId: null,
    feeKind: 'SHIPPING_INSURANCE',
    method: 'FIXED_PER_ORDER',
    value: '0',
    effectiveFrom: '2026-01-01T00:00:00+08:00',
  },
].map((r) => parseFeeRule({ ...r, calibrated: PDD_FEE_DEFAULTS_CALIBRATED }));

/**
 * 退款时平台会返还给卖家的费用类型【M0 校准】。
 * 预估售后损耗 = 退款率 × (成交收入 − 这些可退还的平台费)（data-model F）。
 */
export const PDD_REFUNDABLE_FEE_KINDS = ['TECH_SERVICE', 'COMMISSION'] as const;
