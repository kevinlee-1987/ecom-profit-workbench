/**
 * 拼多多原始订单状态 → 统一的订单阶段（003 T032，research R8）。
 *
 * 【M0 校准】下表是 M0 前的占位映射，状态名称要用 M0 卖家的真实订单报表确认后再修改本文件和 fixture。
 * 无法识别的状态返回 unrecognized = true，由写入器标记 orderStatusUnrecognized 并告警（FR-009）。
 * 报表没有收货时间列时，「已收货」类状态用来推出收货时间（receivedAtSource = STATUS）。
 */
export type OrderStage = 'UNPAID' | 'PAID' | 'SHIPPED' | 'RECEIVED' | 'CLOSED';

const MAP: Readonly<Record<string, OrderStage>> = {
  待支付: 'UNPAID',
  待发货: 'PAID',
  已发货: 'SHIPPED',
  待收货: 'SHIPPED',
  已签收: 'RECEIVED',
  已收货: 'RECEIVED',
  交易成功: 'RECEIVED',
  已完成: 'RECEIVED',
  已取消: 'CLOSED',
  交易关闭: 'CLOSED',
};

export function mapOrderStatus(raw: string): { stage: OrderStage | null; unrecognized: boolean } {
  const stage = MAP[raw.trim()];
  return stage ? { stage, unrecognized: false } : { stage: null, unrecognized: true };
}

/**
 * 收货时间：报表有收货时间列时直接用（COLUMN）；没有时，「已收货」类状态取报表中的状态更新时间（STATUS，
 * 【M0 确认】真实报表里哪一列是状态更新时间）；都没有时为 null。
 */
export function resolveReceivedAt(
  column: Date | null,
  stage: OrderStage | null,
  statusUpdatedAt: Date | null,
): { receivedAt: Date | null; receivedAtSource: 'COLUMN' | 'STATUS' | null } {
  if (column) return { receivedAt: column, receivedAtSource: 'COLUMN' };
  if (stage === 'RECEIVED' && statusUpdatedAt) return { receivedAt: statusUpdatedAt, receivedAtSource: 'STATUS' };
  return { receivedAt: null, receivedAtSource: null };
}
