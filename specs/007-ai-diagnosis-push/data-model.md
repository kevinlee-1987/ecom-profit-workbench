# Data Model: AI 体检与企业微信推送

**Feature**: 007-ai-diagnosis-push | **Date**: 2026-09-27

所有表都有 `tenantId`，受 005 R12 的 Prisma tenant 守卫约束；金额、比率在 JSON 中一律以 Decimal 字符串保存。

---

## 1. DiagnosisRun（体检任务 + 快照）

| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId | | |
| trigger | `MANUAL` / `WEEKLY_AUTO` | |
| requestedBy | userId? | 自动体检为空 |
| storeIds | string[] | 体检范围（只含当时 ACTIVE 的店铺） |
| periodFrom, periodTo | date | 统计期（北京时间） |
| compareFrom?, compareTo? | date | 对比期；受可查看天数限制无法对比时为空（spec 边界情况） |
| isoWeek? | string | 仅 WEEKLY_AUTO，如 `2026-W40` |
| status | `QUEUED` / `GATHERING` / `WRITING` / `DONE` / `FAILED` | |
| generator? | `LLM` / `TEMPLATE` | DONE 时有值 |
| templateReason? | `LLM_UNAVAILABLE` / `VALIDATION_FAILED` | generator = TEMPLATE 时有值 |
| provider? | string | 最终采用的模型名称 |
| charged | boolean | 是否已扣手动体检次数（research R6） |
| findings | JSON | Finding[]（§5），快照 |
| aliasMap | JSON | `{stores: {店铺1: storeId}, products: {商品A: [storeId, productId]}, plans: {计划1: [storeId, planId]}}`；（009）店铺项另记 `platformLabel`（店铺所在平台的显示名），用于发给模型的 finding.platform |
| report | JSON? | 已还原名称的报告（§6） |
| validationLog | JSON | 每次模型输出的校验结果：`[{provider, attempt, passed, failures[]}]`（不含 prompt 正文） |
| rebuildingStoreIds | string[] | 体检时正在重算的店铺，报告中注明（spec 边界情况） |
| failureCode? | string | FAILED 时的原因 |
| createdAt, startedAt?, finishedAt? | | |

- 部分唯一索引：`(tenantId) WHERE status IN ('QUEUED','GATHERING','WRITING')`（同一租户同时只有一个任务，FR-011）
- 部分唯一索引：`(tenantId, isoWeek) WHERE trigger = 'WEEKLY_AUTO'`（同一周只执行一次，FR-018a）
- 索引：`(tenantId, createdAt DESC)`（历史列表）

**状态机**

```text
QUEUED ──▶ GATHERING ──▶ WRITING ──▶ DONE
   │            │            │
   └────────────┴────────────┴──▶ FAILED（系统错误；charged = false）
```

- WRITING 中默认模型失败 → 备用模型；两次校验失败或全部不可用 → 仍为 DONE，generator = TEMPLATE
- `charged = true` 只在 generator = LLM 或 templateReason = VALIDATION_FAILED、且 trigger = MANUAL 时设置（research R6）

## 2. PushConfig（每租户一条）

| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId（唯一） | | |
| webhookCipher | bytes | AES-256-GCM 密文（research R10） |
| webhookMasked | string | `…key=1a2b****9f0e`，只用于显示 |
| enabledReport, enabledDaily, enabledWeeklyAuto, enabledNotice | boolean | 四类开关，新建时全部为 true（FR-015） |
| lastTestAt?, lastTestOk? | | 测试消息结果 |
| lastSendAt?, lastSendOk?, lastError? | | 最近一次推送结果；lastError 为去掉查询串后的可读原因 |
| updatedBy, updatedAt, version | | 修改需带 expectedVersion，冲突返回 409 |

## 3. PushMessage（推送记录）

| 字段 | 类型 | 说明 |
|---|---|---|
| id, tenantId | | |
| type | `REPORT` / `DAILY` / `NOTICE_TRANSFER` / `NOTICE_QUOTA` / `NOTICE_SYNC_PAUSED` / `NOTICE_SYNC_STALE` / `TEST` | |
| dedupeKey | string | 唯一（research R11） |
| refId? | string | runId、outbox 事件 id 等 |
| content | text | 已渲染的 markdown（≤ 4,096 字节 UTF-8） |
| status | `PENDING` / `SENT` / `FAILED` | |
| attempts | int | ≤ 4（首次 + 3 次重试） |
| lastError? | string | |
| createdAt, sentAt? | | |

唯一索引 `(tenantId, dedupeKey)`。

## 4. SyncStaleNotice（报表超时推送的状态）

`tenantId, storeId, kind, staleSince, notifiedAt?, resolvedAt?`；唯一键 `(tenantId, storeId, kind, staleSince)`。
每 10 分钟扫描：新发现的超时插入一行并创建 PushMessage；已恢复的写 resolvedAt。

---

## 5. Finding 与 Fact（JSON，契约见 contracts/checks.md）

```text
Finding { checkId, category: PROFIT | ROI | CONVERSION | AFTERSALES | DATA_QUALITY,
          storeId | null, severity: HIGH | MEDIUM | LOW | OK | INSUFFICIENT_DATA,
          subject?: {kind: STORE | PRODUCT | PLAN | FEE_KIND | REPORT_KIND, id},
          facts: Fact[], insufficientReason? }
Fact    { key: "F12", kind: money | roi | pct | count | days | date, raw: DecimalString | int | date, text: "480.00 元" }
```

- Fact.key 在一次体检内唯一且稳定（按 Finding 顺序编号）
- `text` 由 005 的 `fmtMoney` / `fmtRoi` / `fmtPct` 生成，是报告中唯一允许出现的数字来源（research R3）

## 6. Report（JSON）

```text
Report { summary: string, issues: [{checkId, severity, title, explanation, suggestion, factKeys[]}],
         insufficient: [{checkId, reason}], period: {from, to, compareFrom?, compareTo?},
         generator: LLM | TEMPLATE, generatedAt }
```

保存的是占位符已替换、代号已还原后的最终文本；`factKeys` 保留，页面上点击数字可以展开对应 Fact。

---

## 7. 校验规则

- Webhook：`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=` + 36 位 UUID（小写或大写十六进制与连字符），不接受其他主机、端口、路径或多余参数
- 体检统计期：`7` 或 `30` 天（默认 7），不超过套餐可查看天数；对比期为紧邻的前一段同长度区间，超出可查看范围时不做对比
- 体检店铺范围：1–20 家，都必须属于本租户且 ACTIVE（沿用 006 research R3，不满足则 404）
- 推送内容：按 UTF-8 计算不超过 4,096 字节
- 保留期：DiagnosisRun、PushMessage、SyncStaleNotice 保留 13 个月

## 8. 跨功能影响

| 功能 | 修改 |
|---|---|
| 001 | QuotaChecker：`checkAiDiagnosis` 拆为 `peekAiDiagnosis` + `consumeAiDiagnosis`，新增 `checkAutoDiagnosis`；Plan 额度 JSON 新增 `autoDiagnosisPerWeek`（所有套餐默认 1）；permissions.md 新增 `push.configure`、`push.read`、`aiDiagnosis.read`；PurgeAck module 新增 `diagnosis` |
| 005 | `shared/alert.ts`（T075）增加 `WeComOpsSink` 出口的挂载点 |
| 006 | `access.ts` 新增 `systemDashboardScope(tenantId, storeIds?)`；看板布局增加体检入口插槽 |

## 9. 实现说明（2026-09-27）

- PushMessage.status 增加 `CANCELLED`：删除 Webhook 时把未发送的消息标为取消（contracts/http-api.md 第 2 节）
- 配额：001 的 `DbQuotaChecker` 已实现 `peekAiDiagnosis` / `consumeAiDiagnosis` / `checkAutoDiagnosis`，007 在 `diagnosis/deps.ts` 定义 `DiagnosisQuota` 接口直接使用，没有改 003 的 `shared/quota.ts`
- 永久删除：`REQUIRED_PURGE_MODULES` 增加 `diagnosis`（全部模块从 3 个变为 4 个），店铺和租户都要等 007 确认后才算清除完
- 事件路由：`store.transferred`、`notify.requested`、`store.purge`、`tenant.purge` 都投递到队列 `push-events`
- 扇出任务（每日摘要、每周自动体检、超时扫描）是系统级扫描，用显式 raw SQL 只取 tenantId；每个租户内的查询仍带 tenantId
- 体检与推送接口直接用 001 的 `withUser(action)`，没有单独的 appRoute 包装
