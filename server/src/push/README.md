# push — 企业微信推送（007）

体检报告、每日摘要、系统通知推到卖家的企业微信群；运营告警推到运营群。规格见 `specs/007-ai-diagnosis-push/`。

## Webhook 是密钥

- 只接受 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<36 位 UUID>`（`webhook.ts`，同时防 SSRF）
- AES-256-GCM 加密保存（`shared/secret-box.ts`，密钥 `PUSH_SECRET_KEY`，与手机号密钥分开）；接口只返回脱敏地址 `…key=1a2b****9f0e`
- 只在发送函数内解密；错误信息经过 `redactSecrets` 去掉查询串；`tests/integration/leak/webhook-leak.test.ts` 扫描日志和返回值

## 推送管道

所有来源都走 `services/enqueue.service.ts`：没有配置或对应开关关闭 → 不创建消息；`PushMessage (tenantId, dedupeKey)` 唯一，只有真正插入才入队 `push-send`。

| 来源 | dedupeKey | 开关 |
|---|---|---|
| 体检报告 | `report:{runId}` | 手动体检看「体检报告」，每周自动体检只看「每周自动体检」 |
| 每日摘要 | `daily:{tenantId}:{yyyy-mm-dd}` | 每日摘要 |
| 店铺被转出 | `transfer:{fromStoreId}:{at}` | 系统提醒 |
| 配额快用完 / 降级暂停同步 | `notify:{outbox 事件 ID}` | 系统提醒 |
| 报表超过 24 小时未同步 | `stale:{storeId}:{kind}:{staleSince}` | 系统提醒 |

发送（`jobs/push-send.ts`）：每个 Webhook 每分钟最多 20 条，超出或企业微信返回限流时延后到下一分钟（不计重试）；
「Webhook 无效」一类 errcode 不重试，直接失败并显示在设置页；其他失败按 30 秒、2 分钟、10 分钟重试，最多 3 次。

## 定时任务（`worker.ts`，队列 push-cron，北京时间）

| 任务 | 时间 | 幂等 |
|---|---|---|
| `push.daily-fanout` | 每天 9:00 | dedupeKey 按日期 |
| `diagnosis.weekly-fanout` | 每周一 9:00–23:00 每小时 | `(tenantId, isoWeek)` 唯一索引；本周已执行的租户不再扣每周额度；没有店铺或正有体检进行中的租户先跳过、下个整点再试 |
| `push.sync-stale-scan` | 每 10 分钟 | 每段超时一条 SyncStaleNotice |
| `diagnosis.retention` | 每天 3:30 | 删除 13 个月前的记录 |

## 运营告警

`ops-sink.ts` 在 worker 和 web 启动时注册（`OPS_WECOM_WEBHOOK` 为空则只写日志）。合并规则在 `shared/alert.ts`：同一告警 30 分钟只发一次，窗口结束时补发累计次数。
载荷类型 `OpsAlert` 只有告警码、报表类型、字段名和计数，没有经营数据。
