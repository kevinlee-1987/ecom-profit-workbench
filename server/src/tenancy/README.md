# tenancy — 租户、成员、店铺与套餐（001）

规格见 `specs/001-tenant-auth/`。身份层的跨租户查询（按用户查所属租户、系统级到期扫描）用显式的 raw SQL，不经过租户守卫；
其余查询都带 `tenantId`，tenantId 只来自服务端会话。

## 模块

| 文件 | 内容 |
|---|---|
| `tenants.ts` | 新建租户（本人成为 OWNER，每人最多拥有 5 个）、接受待处理邀请、列出用户所属租户 |
| `membership.ts` | 邀请（7 天有效）、改角色、移除成员、转让所有权（对方必须是 ADMIN，接受后生效）、改租户名称 |
| `store.ts`、`store-state.ts` | 店铺绑定、转移、解绑、删除与撤销；状态机见下 |
| `store-lookup.ts` | `StoreBindingLookup` 正式实现：003 上传、004、005 判断店铺是否属于当前租户、能否同步 |
| `plans.ts`、`plan-change.ts` | 套餐与额度；运营方改套餐，降级后超出店铺数时暂停多余店铺的同步并通知所有者 |
| `quota.ts` | `QuotaChecker` 正式实现：上传、重算、绑定、AI 体检（先查后扣）、每周自动体检；运营方发起的操作不计配额 |
| `visible-from.ts` | 当前套餐允许查看的最早日期（免费版 7 天），005 查询和 006 看板用它截取范围 |
| `purge.ts`、`tenant-delete.ts` | 待删除到期后的永久删除协调；注销租户 |

## 权限矩阵

在 `shared/permissions.ts`，与 `specs/001-tenant-auth/contracts/permissions.md` 逐项一致，`tests/unit/shared/permissions.test.ts` 每一格都有断言。
新增 action 时三处同时修改。Route Handler 用 `withUser('<action>', ...)` 在进入处理函数前判断；服务层对「ADMIN 不能移除 ADMIN」这类细则再判断一次。

## 店铺状态机

```
ACTIVE ──转走──▶ TRANSFERRED_OUT（新租户建一条新的店铺记录，历史数据留在旧 storeId 上）
ACTIVE ──解绑保留数据──▶ UNBOUND ──同租户重新绑定──▶ ACTIVE
ACTIVE / UNBOUND ──删除数据──▶ PENDING_DELETE ──30 天内撤销──▶ UNBOUND
PENDING_DELETE ──到期、各模块确认删除──▶ 设置 purgedAt（状态不再变化）
```

- 同一家店 7 天内只能转移一次；冷却期内由运营方核实后批准（`approveTransferByOperator`）。
- 待删除的店铺立刻看不到、停止同步（`StoreBindingLookup` 不再返回）。

## 删除流程（FR-017，research R10）

1. 每天 04:00 的 `tenant.purge-due`：对到期的待删除店铺、以及到期的待注销租户下全部未清除的店铺（包括已转出的）发出 `store.purge`；
   003、004、005 各自删除自己的数据后调用 `purgeAck(tenantId, storeId, module)`，全部模块（`REQUIRED_PURGE_MODULES`）都确认后设置 `Store.purgedAt`，写审计 `store.purged`。
   到期超过 24 小时仍未清除完的店铺告警 `PURGE_STALLED`；没清除完之前每天重发一次，各模块的删除是幂等的。
2. 注销租户：店铺都清除完后发出 `tenant.purge`；各模块确认（`purgeAck(tenantId, null, module)`）后，删除成员、邀请、所有权转让、设备令牌、通知、用量计数，
   清空会话和用户的当前租户，设置 `Tenant.purgedAt`，写审计 `tenant.purged`。审计日志保留。
3. 007 落地后，把 `diagnosis` 加入 `REQUIRED_PURGE_MODULES`。

## 套餐额度的配置

套餐和额度是种子数据（`plans.ts` 的 `PLANS`，`prisma/seed.ts` 与 `ensurePlans` 写入），与 data-model §5 一致；`null` 表示不限。
运营方在后台改某个租户的套餐（可指定生效时间），写审计 `plan.set` 并发出 `plan.changed`。新注册租户的套餐取 `DEFAULT_PLAN`（内测期 BETA）。
