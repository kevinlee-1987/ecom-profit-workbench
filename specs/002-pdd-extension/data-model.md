# Data Model: 拼多多浏览器插件

**Feature**: 002-pdd-extension | **Date**: 2026-09-23

## A. 插件本地状态（`chrome.storage.local` / `chrome.storage.session` / IndexedDB）

插件本地不存任何买家个人信息；IndexedDB 中只可能出现**脱敏后**的报表（research R4）。

### AuthState（storage.local）
`deviceToken, userDisplayName, tenantName, obtainedAt`；令牌无效时清空，并显示「请重新登录」。

### StoreBindingCache（storage.local）
`[{storeId, platform: 'PDD', platformStoreId, storeName, boundAt}]`；只是服务端绑定关系的缓存，每次启动和每轮同步前都会刷新。
（009）实际字段为 `{storeId, platform: 'PDD' | 'TAOBAO', shopType?, platformStoreId, storeName, syncEnabled}`；按 `(platform, platformStoreId)` 查找。旧版本存下的绑定没有 platform，读取时补为 `PDD`。

### SyncJob（storage.local，research R7）
| 字段 | 说明 |
|---|---|
| jobId | `{storeId}:{kind}:{subKind?}:{rangeFrom}:{rangeTo}:{purpose}` |
| platform | （009）任务所属平台 `PDD` \| `TAOBAO`，引擎按它取适配器；旧版本存下的任务没有这个字段，读取时补为 `PDD` |
| storeId, platformStoreId | platformStoreId 是创建任务时记下的平台店铺 ID，用来核对是否串店（R8） |
| kind, subKind | `ORDER`、`BILL`（`FUND_DETAIL` / `RECONCILIATION`）、`PROMO`（`FULL_SITE` / `SEARCH` / `SCENE`）、`PRODUCT`（拼多多的子类；009：子类由各平台适配器的 `targets()` 决定，淘宝在 M0 前不分子类） |
| purpose | `REGULAR` \| `PROMO_HOURLY` \| `MANUAL` \| `BACKFILL` |
| rangeFrom, rangeTo | 日期 |
| state | 见下方状态机 |
| exportTaskRef? | 适配器返回的平台导出任务标识，由适配器自己解释 |
| attempts, nextAttemptAt | 逐步加大的重试间隔：1、2、4…分钟，上限 60 分钟 |
| tempFileId? | 指向 IndexedDB 中脱敏后的文件 |
| batchId? | 003 返回的批次 ID |
| result? | `{status, rowCount, sellerMessage}` |
| errorCode? | 适配器的错误码见 contracts/platform-adapter.md「错误约定」；服务端返回的状态见 contracts/server-api.md「插件对上传结果的处理」；另有 `FILE_TOO_LARGE` |
| createdAt, updatedAt | |

```text
QUEUED → EXPORT_REQUESTED → WAITING_EXPORT → DOWNLOADING → STRIPPING → UPLOADING → WAITING_SERVER → DONE
   任一步骤 ─▶ FAILED（可重试；attempts 超过上限后停止）
   STRIPPING ─▶ PAUSED_FORMAT（自检不通过，暂停这一类。插件版本或 RULES_VERSION 变化后自动解除；卖家也可以点「重试」，重试一次仍不通过就继续暂停）
   任一步骤 ─▶ ABORTED_STORE_CHANGED（当前登录的店铺变了，丢弃文件）
   任一步骤 ─▶ SKIPPED_LOGIN（平台后台登录过期，恢复后重新入队；009：只跳过用到过期登录范围的类别）
   任一步骤 ─▶ PAUSED_FORMAT（009：适配器报 RISK_CONTROL，平台要求安全验证，暂停这一类，卖家在后台手动验证后点「重试」）
   WAITING_SERVER ─▶ REJECTED（服务端拒收：个人信息 / 店铺不一致 / 配额不足；前两种会暂停这一类）
```

- 已完成（DONE / REJECTED / ABORTED）的任务保留 7 天，供面板显示历史，之后清理。
- 同一个 jobId 存在未完成的任务时，不会重复创建（手动同步和自动同步会合并，US3-3）。

### SchedulerState（storage.local）
`nextRegularAt, lastRegularAt, lastPromoAt, lastRealtimeAt, pausedKinds[], remoteConfig{minVersion, disabledKinds, intervals}, remoteConfigFetchedAt`

（009）新增或改动的字段：
- `platformLogins: Record<'{platform}/{loginScope}', {state: 'OK' | 'EXPIRED', loginUrl, checkedAt}>`：按平台和登录范围记录最近一次登录检查结果（拼多多只有 `PDD/default`）。平台没有绑定的店时不检查它的登录，已记下的登录过期也会清掉、不再提醒。
- `pendingRounds: Record<storeId, {platform, purpose: 'MANUAL' | 'REGULAR'}>`：店铺锁被占着时等它结束后要补做的一轮，按店铺记录。
- `pausedKinds` 的每一项记下暂停时这家店所在平台的 `RULES_VERSION` 和插件版本，任一变化后自动解除。
- `remoteConfig.disabledKinds` 支持 `PLATFORM/KIND[:SUB]`（只停这个平台）。
- 旧版本的单值字段 `platformLogin`、`pendingRound` 读取时自动升级为 `platformLogins['PDD/default']`、`pendingRounds`。

### BackfillProgress（storage.local）
`[{storeId, kind, subKind?, targetFrom, targetTo, doneRanges: [from, to][]}]`；在它基础上可以断点续传（US5-2）。

### StoreLock（storage.session）
`{storeId: {holderJobIds, acquiredAt}}`；浏览器重启后自动清空。

### TempFile（IndexedDB `pdd-profit-temp`）
`{id, jobId, bytes（脱敏后）, format: 'csv' | 'xlsx', createdAt}`；上传成功、放弃，或超过 24 小时后删除。

### StatusView（从上面的数据派生，不单独存）
每个店铺、每类报表的上次成功时间和条数，以及最近一次结果；登录状态；是否有需要卖家处理的提醒（登录过期、连续失败 3 次、需要升级）。
角标规则：有红色提醒显示「!」，同步中显示「…」，其他情况为空。
（009）面板按平台分卡片，每个平台各自显示识别到的店铺、绑定和同步状态；登录提醒按这个平台的各个登录范围给出入口，RISK_CONTROL 暂停时给出「去后台验证」入口。

## B. 服务端新增（归 003，research R11）

### PromoRealtimeSnapshot
| 字段 | 说明 |
|---|---|
| tenantId, storeId, planId, bizDate | 唯一键 (tenantId, storeId, planId, bizDate) |
| planName, planType | |
| spend, gmv | Money，这一天截至 capturedAt 的累计值 |
| capturedAt | 插件读取的时间；**只有比已有值更新时才覆盖** |
| updatedAt | |

只供看板展示；不发 `ingest.completed`，不进入 005 的计算。

### SyncRoundSummary（用于统计 SC-002 的同步成功率）
`tenantId, storeId, roundId, purpose, pluginVersion, startedAt, finishedAt, items: [{kind, subKind?, outcome, code?}]`；
唯一键 (tenantId, roundId)，重复上报时覆盖。成功率 = DONE 的数量 ÷ (所有 item 数 − SKIPPED_LOGIN 的数量)，按租户、店铺、日期统计。**不包含报表内容。**

### ExtensionErrorReport
`tenantId, platform, storeId?, kind, step, code, pluginVersion, adapterVersion, pageMarker, occurredAt, count`；
按 (tenantId, platform, kind, step, code, pluginVersion) 在 1 小时内合并计数，并调用 003 的 `alert`。**不包含报表内容。**
（009）`platform` 默认 `PDD`（旧版插件不上报平台），唯一键加上 platform；告警 details 带 platform。

## C. 服务端依赖（归 001，尚未编写 spec）

以下是 002 对 001 的需求，在编写 001 spec 时要纳入：

- **StoreBinding**：`tenantId, platform, platformStoreId, storeName, boundBy, boundAt, status: ACTIVE | UNBOUND | TRANSFERRED_OUT, transferredTo?, transferredAt?`；
  (platform, platformStoreId) 在 status = ACTIVE 时唯一。
- **StoreTransferAudit**：`fromTenantId, toTenantId, platformStoreId, actorUserId, at, reason`；同一家店 7 天冷却期（research R10）。
- **DeviceToken**：`tenantId, userId, deviceLabel, createdAt, lastSeenAt, revokedAt?`；web 端可以查看和撤销。
- **通知**：发生转移时通知原租户（站内信，以及 007 的企业微信推送，如已设置）。
