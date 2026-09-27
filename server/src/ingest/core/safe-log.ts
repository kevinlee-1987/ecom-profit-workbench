import { log, type LogFields } from '../../shared/log.js';

/**
 * ingest 专用日志（003 T053，宪章原则 I）：只输出白名单字段，其他字段一律丢弃；
 * 错误只记类名（数据库等错误信息里可能带有单元格原值）。
 */
const ALLOWED = new Set([
  'job',
  'tenantId',
  'storeId',
  'batchId',
  'kind',
  'subKind',
  'rowCount',
  'okCount',
  'errorCount',
  'status',
  'durationMs',
  'count',
  'queues',
  'ruleVersion',
]);

export function safeLog(level: 'info' | 'warn' | 'error', msg: string, fields: LogFields = {}, err?: unknown): void {
  const out: LogFields = {};
  for (const [k, v] of Object.entries(fields)) if (ALLOWED.has(k)) out[k] = v;
  if (err !== undefined) out['errorName'] = err instanceof Error ? err.name : typeof err;
  log(level, msg, out);
}
