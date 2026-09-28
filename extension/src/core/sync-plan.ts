import type { JobPurpose } from '../storage/types';
import type { ReportKind, TargetInfo } from './adapter';

/**
 * 每轮同步要拉哪些报表、哪几天（002 FR-011、research R7、R13）。
 * 日期一律按北京时间（拼多多后台按北京时间出报表）。
 */

/**
 * 日常同步（及手动同步）每类报表覆盖的天数，含今天。
 * 订单和资金明细会在下单后很多天里继续变化（退款、确认收货、结算），所以窗口更长。
 * 【M0 校准】按真实店铺的退款、结算周期调整。
 */
export const REGULAR_RANGE_DAYS: Record<ReportKind, number> = { ORDER: 15, BILL: 15, PROMO: 3, PRODUCT: 3 };
/** 推广报表每小时同步：昨天和今天（FR-011） */
export const PROMO_HOURLY_DAYS = 2;
/** 首次绑定回填的天数（FR-018） */
export const BACKFILL_DAYS = 90;
/** 回填时类别的先后顺序（research R13） */
export const BACKFILL_ORDER: readonly ReportKind[] = ['ORDER', 'BILL', 'PROMO', 'PRODUCT'];

const DAY = 86_400_000;

export function beijingToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function addDays(ymd: string, n: number): string {
  return new Date(new Date(`${ymd}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY) + 1;
}

/** 按单次导出的最大天数切段，从近到远 */
export function splitRange(from: string, to: string, maxDays: number): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let end = to;
  while (end >= from) {
    const start = addDays(end, -(Math.max(1, maxDays) - 1));
    out.push([start < from ? from : start, end]);
    end = addDays(start, -1);
  }
  return out;
}

/** 对半拆分（文件过大时） */
export function halve(from: string, to: string): [[string, string], [string, string]] | null {
  const n = daysBetween(from, to);
  if (n <= 1) return null;
  const mid = addDays(from, Math.floor(n / 2) - 1);
  return [
    [from, mid],
    [addDays(mid, 1), to],
  ];
}

export interface PlannedJob {
  info: TargetInfo;
  rangeFrom: string;
  rangeTo: string;
}

/** 一轮同步（非回填）要创建的任务 */
export function planRound(purpose: Exclude<JobPurpose, 'BACKFILL'>, targets: readonly TargetInfo[], today: string): PlannedJob[] {
  const list = purpose === 'PROMO_HOURLY' ? targets.filter((t) => t.target.kind === 'PROMO') : targets;
  return list.flatMap((info) => {
    const days = purpose === 'PROMO_HOURLY' ? PROMO_HOURLY_DAYS : REGULAR_RANGE_DAYS[info.target.kind];
    return splitRange(addDays(today, -(days - 1)), today, info.maxRangeDays).map(([rangeFrom, rangeTo]) => ({ info, rangeFrom, rangeTo }));
  });
}
