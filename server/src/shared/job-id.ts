/**
 * BullMQ 的自定义任务 ID 不允许包含冒号（实测 bullmq 6：「Custom Id cannot contain :」）。
 * 约定文档中的 jobId 用冒号示意各部分（如 `process:{batchId}`），实现时统一用这里以 `|` 拼接。
 * 各部分里如果出现冒号，替换成下划线，保证拼出来的 ID 始终合法、且同样的输入得到同样的 ID（用于去重）。
 */
export function jobId(...parts: Array<string | number>): string {
  return parts.map((p) => String(p).replaceAll(':', '_')).join('|');
}
