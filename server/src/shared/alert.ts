import { log } from './log.js';
import type { Redis } from './redis.js';

/**
 * 统一告警（003 research R12、005 T075，宪章原则 IV：报表改版要能被第一时间发现）。
 * 同一个告警键 `alert:{code}:{storeId}:{kind}` 在 30 分钟内只发一次，重复次数累加到这一条上。
 * 出口：结构化日志（总是写），以及通过 registerAlertSink 挂载的出口（007 的企业微信运营群，005 T088）。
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

/**
 * 交给出口的告警载荷（007 research R12）：只有告警码、报表类型、涉及的字段名和计数，
 * 不带租户、店铺标识和任何金额等经营数据。
 */
export interface OpsAlert {
  code: string;
  reportKind?: string;
  fields?: string[];
  storeCount: number;
  count: number;
  firstAt: string;
  lastAt: string;
}

export interface AlertSink {
  name: string;
  send(alert: OpsAlert): Promise<void>;
}

export const ALERT_WINDOW_SEC = 30 * 60;

const sinks: AlertSink[] = [];

export function registerAlertSink(sink: AlertSink): void {
  if (!sinks.some((s) => s.name === sink.name)) sinks.push(sink);
}

/** 仅供测试 */
export function clearAlertSinksForTest(): void {
  sinks.length = 0;
}

export function alertKey(a: Pick<AlertInput, 'code' | 'storeId' | 'kind'>): string {
  return `alert:${a.code}:${a.storeId ?? '-'}:${a.kind ?? '-'}`;
}

const metaKey = (key: string) => `alert-meta:${key}`;
/** 补发用的计数：比窗口多保留一会儿（窗口键本身在 30 分钟时过期） */
const countKey = (key: string) => `alert-count:${key}`;

interface AlertMeta {
  code: string;
  reportKind?: string;
  fields: string[];
  firstAt: string;
  reportedCount: number;
}

/** details 中的字符串数组视为字段名 / 规则名（如 missing、columns、fields），其余值不外发 */
function fieldsOf(details: AlertDetails | undefined): string[] {
  const out = new Set<string>();
  for (const v of Object.values(details ?? {})) if (Array.isArray(v)) v.forEach((x) => out.add(x));
  return [...out].slice(0, 20);
}

async function notifySinks(alert: OpsAlert): Promise<void> {
  for (const s of sinks) {
    try {
      await s.send(alert);
    } catch (e) {
      log('error', 'alert.sink-failed', { sink: s.name, code: alert.code, error: e instanceof Error ? e.name : 'unknown' });
    }
  }
}

/** @returns sent 为 true 表示本次实际发出；count 为窗口内累计次数 */
export async function alert(redis: Redis, a: AlertInput, now: Date = new Date()): Promise<{ sent: boolean; count: number }> {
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
    const meta: AlertMeta = { code: a.code, ...(a.kind ? { reportKind: a.kind } : {}), fields: fieldsOf(a.details), firstAt: now.toISOString(), reportedCount: 1 };
    // 元数据比窗口多保留一会儿，供窗口结束时的补发扫描
    await redis.set(metaKey(key), JSON.stringify(meta), 'EX', ALERT_WINDOW_SEC * 2);
    await redis.set(countKey(key), '1', 'EX', ALERT_WINDOW_SEC * 2);
    await notifySinks({ code: meta.code, ...(meta.reportKind ? { reportKind: meta.reportKind } : {}), fields: meta.fields, storeCount: 1, count: 1, firstAt: meta.firstAt, lastAt: meta.firstAt });
    return { sent: true, count: 1 };
  }
  const count = await redis.incr(key);
  await redis.incr(countKey(key));
  return { sent: false, count };
}

/**
 * 窗口结束时的补发（由 worker 定时调用）：窗口已过、且次数比首次发出时增加的告警，再调用一次各出口。
 * @returns 补发的条数
 */
export async function flushAlertWindows(redis: Redis, now: Date = new Date()): Promise<number> {
  let cursor = '0';
  let flushed = 0;
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'alert-meta:*', 'COUNT', 200);
    cursor = next;
    for (const mk of keys) {
      const raw = await redis.get(mk);
      if (!raw) continue;
      const meta = JSON.parse(raw) as AlertMeta;
      if (Date.parse(meta.firstAt) + ALERT_WINDOW_SEC * 1000 > now.getTime()) continue;
      const ck = countKey(mk.slice('alert-meta:'.length));
      const count = Number((await redis.get(ck)) ?? meta.reportedCount);
      await redis.del(mk, ck);
      if (count > meta.reportedCount) {
        await notifySinks({ code: meta.code, ...(meta.reportKind ? { reportKind: meta.reportKind } : {}), fields: meta.fields, storeCount: 1, count, firstAt: meta.firstAt, lastAt: now.toISOString() });
        flushed++;
      }
    }
  } while (cursor !== '0');
  return flushed;
}
