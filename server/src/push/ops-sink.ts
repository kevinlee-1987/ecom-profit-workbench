import { registerAlertSink, type AlertSink, type OpsAlert } from '../shared/alert.js';
import { log } from '../shared/log.js';
import { opsAlertMessage } from './templates/index.js';
import { sendToWebhook } from './webhook.js';

/**
 * 运营告警出口（007 T046、research R12）：把 005 T088 的告警推到运营群。
 * 同一告警 30 分钟内只发一次、窗口结束时补发累计次数（由 shared/alert.ts 负责）；载荷只有告警码、报表类型、字段名和计数，
 * 没有任何卖家经营数据（OpsAlert 类型保证）。不写 PushMessage；运营群地址不出现在日志中。
 */
export class WeComOpsSink implements AlertSink {
  readonly name = 'wecom-ops';

  constructor(
    private readonly webhook: string,
    private readonly fetchImpl?: typeof fetch,
  ) {}

  async send(alert: OpsAlert): Promise<void> {
    const r = await sendToWebhook(this.webhook, opsAlertMessage(alert), this.fetchImpl ? { fetchImpl: this.fetchImpl } : {});
    if (!r.ok) log('warn', 'ops-alert.send-failed', { code: alert.code, error: r.error });
  }
}

/** 配置了运营群地址时注册；否则告警只写日志 */
export function registerOpsSink(webhook: string | null, fetchImpl?: typeof fetch): boolean {
  if (!webhook) return false;
  registerAlertSink(new WeComOpsSink(webhook, fetchImpl));
  return true;
}
