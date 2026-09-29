# Contract: 001 发出的事件

通过 004 的共享 outbox 写入，再由 003 的 `shared/events.ts` 分发。

| 事件 | payload | 订阅方 | 用途 |
|---|---|---|---|
| `store.transferred` | `{fromTenantId, fromStoreId, toTenantId, toStoreId, platform, shopType, platformStoreId, at}`（009：新增 `shopType`，为转入后新店铺记录的店铺类型，淘宝平台为 `TAOBAO` / `TMALL`，拼多多为 null） | 007（推送）；001 自己写 Notification | 通知原租户（FR-014） |
| `store.purge` | `{tenantId, storeId}` | 003（删除结构化数据和 `tenants/{t}/stores/{s}/` 下的原始文件）、004（删除店铺级成本、SkuCatalog、SellerFeeConfig、导入批次）、005（删除 OrderProfit、ProfitDaily 等全部结果）、007（删除范围包含该店铺的体检记录和同步超时记录） | 30 天待删除期满后永久删除（FR-017、research R10） |
| `tenant.purge` | `{tenantId}` | 003、004（还要删除共用成本）、005、007（删除体检记录、推送配置和推送记录） | 注销租户时，在所有店铺都 purge 完成之后发出 |
| `plan.changed` | `{tenantId, fromPlan, toPlan, effectiveFrom}` | 001 自己（降级时暂停部分店铺的同步）。006 不订阅：看板每次请求都重新读取 visibleFrom（006 research R7） | FR-024 |
| `notify.requested` | `{tenantId, userId?, type, payload}` | 007 | 企业微信推送；007 实现前没有订阅方，只保留站内信 |

## purge 的完成确认

每个订阅方处理完 `store.purge` 或 `tenant.purge` 后，调用 `purgeAck(tenantId, storeId?, module)`。
四个模块（003、004、005、007）都确认之后，001 才设置 `Store.purgedAt`，并写一条 AuditLog `store.purged`。
超过 24 小时仍有模块没有确认时告警。每个模块的删除必须幂等：同一个事件重复投递时，可以安全地再执行一次。
