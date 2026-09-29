# Data Model: 租户、账号与登录

**Feature**: 001-tenant-auth | **Date**: 2026-09-23

约定：时间存 UTC；表中带 `tenantId` 的都属于租户数据，查询必须带 tenantId（宪章原则 II）。
User、OperatorAccount、Plan 这类全局身份和配置表没有 tenantId，这是有意设计：它们本身就是租户隔离的依据，不是业务数据。

---

## 1. 身份

### User
| 字段 | 说明 |
|---|---|
| id | |
| phoneEnc | 手机号的 AES-256-GCM 密文（research R14） |
| phoneHash | HMAC-SHA256，**唯一**，用于查找 |
| phoneMasked | 如 `138****1234`，用于展示和日志 |
| wechatUnionId? | 唯一；为空表示没有绑定微信 |
| nickname | ≤ 30 字符 |
| status | `ACTIVE` \| `DISABLED` \| `DELETED` |
| lastTenantId? | 登录后默认进入的租户 |
| createdAt | |

### ConsentRecord
`userId, docType: TERMS | PRIVACY, docVersion, acceptedAt, ip`；每次协议版本变化后需要重新同意，每次同意追加一条。

### Session（research R1）
`id, tokenHash（唯一）, userId, activeTenantId?, createdAt, lastSeenAt, expiresAt（lastSeenAt + 7 天）, userAgent, ip`

### OneTimeLoginLink（research R7）
`id, tokenHash（唯一）, phoneHash, createdByOperatorId, expiresAt（24 小时）, usedAt?, createdUserId?`

### OperatorAccount / OperatorSession（research R12）
`OperatorAccount: id, username（唯一）, passwordHash（argon2id）, totpSecretEnc, status, createdAt`；
`OperatorSession`：结构同 Session，另有一个 `totpVerifiedAt` 字段，没有经过二次验证的会话不能访问后台。

## 2. 租户与成员

### Tenant
| 字段 | 说明 |
|---|---|
| id | 全局唯一，也就是 002–005 中的 tenantId |
| name | ≤ 40 字符 |
| ownerUserId | 必须与 OWNER 角色的 Membership 一致 |
| status | `ACTIVE` \| `PENDING_DELETE` |
| deleteAfter? | PENDING_DELETE 时为当前时间 + 30 天；期间租户的业务接口一律返回 403 `TENANT_PENDING_DELETE`，只有所有者可以撤销 |
| purgedAt? | 各模块确认 `tenant.purge` 完成、成员等租户级数据删除后设置（T057） |
| createdAt | |

### Membership
`id, tenantId, userId, role: OWNER | ADMIN | VIEWER, invitedBy?, joinedAt, storeScope: null`；
唯一键 (tenantId, userId)；每个租户**恰好一个** OWNER：部分唯一索引保证「最多一个」，「至少一个」由服务层保证（FR-030：所有者不能被移除，也不能改自己的角色，只能通过转让所有权变更）；
`storeScope` 字段预留，本期始终为 null，表示可以看到全部店铺（FR-011）。

### Invitation
`id, tenantId, phoneHash, role: ADMIN | VIEWER, invitedBy, expiresAt（7 天）, status: PENDING | ACCEPTED | REVOKED | EXPIRED`

### OwnershipTransfer
`id, tenantId, fromUserId, toUserId, status: PENDING | ACCEPTED | CANCELLED, createdAt, decidedAt?`

## 3. 店铺（research R9、R10）

### Store
| 字段 | 说明 |
|---|---|
| id | 系统内的 storeId，002–005 都用它 |
| tenantId | |
| platform | `PDD` \| `TAOBAO`（009：取值来自服务端平台注册表 `server/src/platforms/`；淘宝和天猫是同一个平台 `TAOBAO`） |
| shopType? | （009）店铺类型：淘宝平台必填，`TAOBAO`（淘宝店）或 `TMALL`（天猫店）；拼多多为空。由插件识别，绑定后不改；类型变化时须先解绑再重新绑定，生成新的 Store 记录（见 contracts/http-api.md） |
| platformStoreId, name | |
| status | 见状态机 |
| syncEnabled | 降级或待删除时为 false（FR-024） |
| boundBy, boundAt | |
| transferredToStoreId? | 转出时指向新租户的那条 Store |
| deleteAfter?, purgedAt? | |

部分唯一索引：`status = 'ACTIVE'` 时 (platform, platformStoreId) 唯一（FR-012）。
（009）店铺的显示名 `platformLabel` 不入库，由注册表的 `displayLabel(platform, shopType)` 得到：拼多多店为「拼多多」，淘宝平台的店按店铺类型为「淘宝」或「天猫」。
同一租户重新绑定解绑过的店时，只恢复店铺类型相同的那条 UNBOUND 记录。

```text
            ┌──▶ TRANSFERRED_OUT（被其他租户转走；新租户新建一条 ACTIVE 记录）
ACTIVE ─────┼──▶ UNBOUND ──(重新绑定：新建 ACTIVE 记录，或同一租户恢复为 ACTIVE)
            └──▶ PENDING_DELETE ──(30 天内撤销)──▶ UNBOUND
                        └──(到期)──▶ purgedAt 有值（各模块的数据已删除）
```

### PurgeAck（research R10）
`tenantId, storeId?（tenant.purge 时为空）, module: ingest | costs | profit | diagnosis, ackedAt`；唯一键 (tenantId, storeId, module)。
四个模块都确认后，才设置 Store.purgedAt（或完成租户的删除）。

### StoreTransferAudit
`id, platform, platformStoreId, fromTenantId, fromStoreId, toTenantId, toStoreId, actorUserId?, approvedByOperatorId?, reason, at`；
冷却期查询用索引 (platform, platformStoreId, at DESC)。

## 4. 插件设备令牌（research R3）

### DeviceToken
`id, tokenHash（唯一）, tenantId, userId, deviceLabel（≤ 40）, extensionId, createdAt, lastSeenAt, expiresAt（lastSeenAt + 30 天）, revokedAt?, revokedReason?`

以下情况令牌一律视为无效：已撤销、已过期、成员关系已删除、用户已停用。

## 5. 套餐与用量（research R11）

### Plan（种子数据）
`code: BETA | FREE | PAID_1 | PAID_2 | PAID_3, name, limits JSON`，其中 limits 为
`{maxStores, visibleDays, aiDiagnosisPerMonth, autoDiagnosisPerWeek, rebuildPerMonth, uploadsPerHourPerStore}`，没有值的额度表示不限。

| code | maxStores | visibleDays | aiDiagnosisPerMonth | autoDiagnosisPerWeek | 说明 |
|---|---|---|---|---|---|
| BETA | 20 | 不限 | 不限 | 1 | 内测 |
| FREE | 1 | 7 | 3 | 1 | |
| PAID_1 / PAID_2 / PAID_3 | 1 / 5 / 20 | 不限 | 定价确定后配置 | 1 | |

### TenantPlan
`tenantId, planCode, effectiveFrom, setByOperatorId, reason`；取当前生效的最新一条。

### UsageCounter
`tenantId, metric: AI_DIAGNOSIS | REBUILD, periodStart（每月 1 日）, count`；唯一键 (tenantId, metric, periodStart)。

## 6. 审计与通知

### AuditLog（research R13，只追加）
`id, tenantId?, actorType: USER | OPERATOR | SYSTEM, actorId, action, targetType, targetId, before?, after?, reason?, at`；
action 包括：
- 店铺：`store.bind`、`store.transfer`、`store.unbind`、`store.delete_request`、`store.delete_cancel`、`store.purged`
- 成员：`member.invite`、`member.remove`、`member.role_change`、`owner.transfer`
- 套餐：`plan.set`
- 运营：`login_link.issue`、`operator.reparse`、`user.disable`、`user.enable`
- 租户：`tenant.create`、`tenant.delete_request`、`tenant.delete_cancel`、`tenant.purged`
- 平台配置（008，tenantId 为空）：`platform.llm.update`、`platform.llm.test`、`platform.plan.update`

before 和 after 中**不能出现手机号明文**，只能用 phoneMasked。

### Notification（research R15）
`id, tenantId, userId?, type: STORE_TRANSFERRED_OUT | QUOTA_NEAR_LIMIT | SYNC_PAUSED_BY_PLAN | DELETE_SCHEDULED, payload, createdAt, readAt?`
