/**
 * 插件唯一的日志出口（002 T004）：只输出白名单字段，其他字段一律丢弃，
 * 保证报表内容、买家信息、令牌不会出现在控制台日志里。其他文件禁止直接使用 console（eslint）。
 */
const ALLOWED = ['event', 'platform', 'storeId', 'kind', 'subKind', 'state', 'code', 'attempts', 'rowCount', 'durationMs'] as const;
type Field = (typeof ALLOWED)[number];
type Value = string | number | boolean | null;
export type LogFields = Partial<Record<Field, Value>> & { event: string };

/** 只保留白名单字段；字符串截断到 120 字 */
export function pick(fields: Record<string, unknown>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const k of ALLOWED) {
    const v = fields[k];
    if (v === null || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 120);
  }
  return out;
}

export function log(level: 'info' | 'warn' | 'error', fields: LogFields): void {
  // eslint-disable-next-line no-console -- 插件唯一允许的日志出口
  console[level]('[pdd-profit]', JSON.stringify(pick(fields)));
}
