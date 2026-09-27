/**
 * 拼多多资金明细 / 对账中心的原始账单类型 → FeeKind（research R9，data-model B3）。
 *
 * 【M0 校准】下表是 M0 前的占位映射，类型名称要用 M0 卖家的真实账单确认后再修改本文件和 fixture。
 * 未映射的类型记为 OTHER 并返回 unmapped = true，由调用方告警（宪章原则 IV：报表改版要能被发现）。
 * 本文件归 003（报表解析）所有，005 对账时复用（003 T042、005 T055）。
 */
import type { FeeKind } from '../../profit/core/types.js';

const MAP: Readonly<Record<string, FeeKind>> = {
  交易收入: 'INCOME',
  订单收入: 'INCOME',
  售后退款: 'INCOME',
  退款: 'INCOME',
  技术服务费: 'TECH_SERVICE',
  类目扣点: 'COMMISSION',
  扣点: 'COMMISSION',
  运费险: 'SHIPPING_INSURANCE',
};

export function mapBillType(rawType: string): { feeKind: FeeKind; unmapped: boolean } {
  const kind = MAP[rawType.trim()];
  return kind ? { feeKind: kind, unmapped: false } : { feeKind: 'OTHER', unmapped: true };
}

/** 入库时标记 BillFlow.rawTypeUnrecognized 用（003 T042） */
export function isKnown(rawType: string): boolean {
  return !mapBillType(rawType).unmapped;
}
