import { log } from './log.js';
import type { Redis } from './redis.js';

/**
 * 统一告警（003 research R12，宪章原则 IV：报表改版要能被第一时间发现）。
 * 同一个告警键 `alert:{code}:{storeId}:{kind}` 在 30 分钟内只发一次，重复次数累加到这一条上。
 * MVP 先写结构化日志；企业微信运营群推送由 007 通过告警出口接入（005 T088）。
 * details 中只能放列名、规则名、计数等，不能放单元格原文或经营数据明细。
 */
export interface AlertInput {
  code: string;
  tenantId?: string;
  storeId?: string;
  kind?: string;
  /** 默认 warn；报表新增了未知列这类不影响入库的情况用 info */
  level?: 'warn' | 'info';
  details?: AlertDetails;
}

export type AlertDetails = Record<string, string | number | boolean | string[]>;

export const ALERT_WINDOW_SEC = 30 * 60;

export function alertKey(a: Pick<AlertInput, 'code' | 'storeId' | 'kind'>): string {
  return `alert:${a.code}:${a.storeId ?? '-'}:${a.kind ?? '-'}`;
}

/** @returns sent 为 true 表示本次实际发出；count 为窗口内累计次数 */
export async function alert(redis: Redis, a: AlertInput): Promise<{ sent: boolean; count: number }> {
  const key = alertKey(a);
  const first = await redis.set(key, '1', 'EX', ALERT_WINDOW_SEC, 'NX');
  if (first === 'OK') {
    log(a.level ?? 'warn', 'alert', {
      code: a.code,
      tenantId: a.tenantId,
      storeId: a.storeId,
      kind: a.kind,
      count: 1,
      details: a.details ? JSON.stringify(a.details) : undefined,
    });
    return { sent: true, count: 1 };
  }
  const count = await redis.incr(key);
  return { sent: false, count };
}
