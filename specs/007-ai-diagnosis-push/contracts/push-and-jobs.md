# Contract: 推送消息、队列与定时任务

## 1. 队列与任务

| 队列 | 任务 | 触发 | 说明 |
|---|---|---|---|
| `diagnosis` | `diagnosis.run` | `POST /api/diagnosis/runs`；每周自动体检扇出 | 并发 3；priority：MANUAL = 1、WEEKLY_AUTO = 10；payload `{tenantId, runId}`，tenantId 由服务端写入，worker 再校验 run 属于该租户 |
| `push-send` | `push.send` | 写入 PushMessage 之后 | 按 research R10 限流、重试；payload `{tenantId, messageId}` |
| `push-cron` | `push.daily-fanout` | repeatable，cron `0 9 * * *`，tz `Asia/Shanghai` | 查询 enabledDaily 的租户，逐个生成每日摘要 PushMessage |
| `push-cron` | `diagnosis.weekly-fanout` | repeatable，cron `0 9 * * 1`，tz `Asia/Shanghai` | 查询 enabledWeeklyAuto 的租户，`checkAutoDiagnosis` 通过后创建 WEEKLY_AUTO 的 DiagnosisRun 并入队 |
| `push-cron` | `push.sync-stale-scan` | repeatable，每 10 分钟 | research R11；只处理 enabledNotice 的租户 |
| `push-cron` | `diagnosis.retention` | repeatable，每天 3:30 | 删除 13 个月前的 DiagnosisRun、PushMessage、SyncStaleNotice |
| `push-events` | 订阅 | `store.transferred`、`notify.requested`、`store.purge`、`tenant.purge` | 通过 003 `shared/events.ts` 的 subscribe |

所有任务都可以重复执行：扇出按 dedupeKey / 唯一索引去重，发送按 PushMessage.status 判断是否已发。

## 2. 消息模板（markdown，≤ 4,096 字节）

数字全部用 005 的 `fmtMoney` / `fmtRoi` / `fmtPct` 格式化；链接为 `{APP_BASE_URL}/...`（需要登录）。

### REPORT（体检报告摘要）

开关：trigger = MANUAL 时看 `enabledReport`；trigger = WEEKLY_AUTO 时只看 `enabledWeeklyAuto`（关闭 enabledReport 不影响每周自动体检的推送）。

```text
**{每周自动体检 | AI 体检}：{店铺名或"全部店铺（n 家）"}**
> 统计期 {from}～{to}{，对比上期}
{summary}
**需要优先处理**
1. {issue.title}：{issue.explanation 的第一句}
2. …（最多 3 条 HIGH，其次 MEDIUM）
[查看完整报告]({APP_BASE_URL}/diagnosis/{runId})
```
模板生成的报告在标题后加「（模板生成）」。

### DAILY（昨日经营摘要）
```text
**昨日经营摘要 {date}**
{数据可能不完整：{原因}}          ← 有同步超时时才出现
销售额 {income}｜综合利润 {combinedProfit}（利润率 {margin}）
亏钱计划 {n} 个，估算亏损 {loss}
待处理：{同步超时 / 成本覆盖率不足 / 面单包材未设置，逐条}
{多店时：每店一行「{店铺}：销售额 {x}，综合利润 {y}」}
[打开看板]({APP_BASE_URL}/dashboard/overview?preset=yesterday)
```
数字来自 006 `getOverviewView`、`getBreakevenView`（window = 1，按 005 利润接口约定即「昨天」这一整天）、`collectAlerts`，范围为昨天、全部 ACTIVE 店铺（FR-018）。

### NOTICE_*（系统通知）

| type | 文案 |
|---|---|
| NOTICE_TRANSFER | 「店铺 {name} 已被转移到其他账号（{time}）。如非本人操作，请联系客服。」 |
| NOTICE_QUOTA | 「本月{体检 / 同步}额度已使用 {used}/{limit}，{resetAt} 重置。」 |
| NOTICE_SYNC_PAUSED | 「套餐变更后，{n} 家店已暂停同步：{names}。请在设置中选择保留的店铺或升级套餐。」 |
| NOTICE_SYNC_STALE | 「{店铺} 的{报表}已超过 24 小时未同步（上次成功：{time}）。请检查插件和{平台}后台登录状态。」（009：`noticeSyncStale(store, kindLabel, lastSuccessIso, platformLabel)` 多一个参数，{平台} 为店铺的平台显示名：拼多多 / 淘宝 / 天猫） |

### TEST
「企业微信推送已连通。之后的体检报告、每日摘要和提醒会发到这个群。」

### 运营告警（不写 PushMessage）
```text
**[{code}] {reportKind?}**
字段：{fields}｜受影响店铺 {storeCount} 家｜累计 {count} 次
首次 {firstAt}，最近 {lastAt}
```

## 3. 截断规则

按 UTF-8 字节计算；超过 4,096 字节时，从最后一个编号条目开始删除，直到加上「…[查看完整报告](...)」后不超过上限；不在多字节字符中间截断。
