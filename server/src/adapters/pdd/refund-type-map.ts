/**
 * 拼多多原始退款 / 售后状态 → RefundType（research R10，003 data-model Order.refundType）。
 *
 * 【M0 校准】下表是 M0 前的占位映射，状态名称要用 M0 卖家的真实订单报表确认后再修改本文件和 fixture。
 * - refundType 只表示已完成的退款；申请中、已关闭、已撤销的售后返回 null
 * - 无法识别的状态按仅退款处理（口径最保守，利润不会被高估），并返回 unrecognized = true 由调用方告警
 * 本文件归 003（报表解析）所有，005 复用（003 T032、005 T065）。
 */
import type { RefundType } from '../../profit/core/types.js';

const COMPLETED: Readonly<Record<string, RefundType>> = {
  发货前退款: 'BEFORE_SHIP',
  未发货退款: 'BEFORE_SHIP',
  仅退款: 'REFUND_ONLY',
  退货退款: 'RETURN_REFUND',
  部分退款: 'PARTIAL',
};

const NOT_COMPLETED: ReadonlySet<string> = new Set(['退款中', '售后处理中', '退款关闭', '已撤销', '已驳回']);

export function mapRefundType(raw: string | null | undefined): { refundType: RefundType | null; unrecognized: boolean } {
  const s = (raw ?? '').trim();
  if (s === '' || NOT_COMPLETED.has(s)) return { refundType: null, unrecognized: false };
  const t = COMPLETED[s];
  return t ? { refundType: t, unrecognized: false } : { refundType: 'REFUND_ONLY', unrecognized: true };
}
