# Data Model: 淘宝 / 天猫平台接入

**Feature**: 009-taobao-platform | **Date**: 2026-09-28

只列出本功能新增或修改的部分；未列出的实体沿用 001–008。改 schema 一律 `prisma migrate dev`。

## A. 服务端（Prisma）

### A1. Store（001）——新增 shopType

| 字段 | 类型 | 说明 |
|---|---|---|
| platform | string | 取值来自平台注册表：`PDD` \| `TAOBAO`（不在数据库做枚举，新增平台不用改库） |
| **shopType** | string? | 淘宝平台必填：`TAOBAO`（淘宝店）\| `TMALL`（天猫店）；拼多多为空。由插件识别，绑定后不可修改 |

- 唯一约束不变：`(platform, platformStoreId)` 在 status = ACTIVE 时唯一（部分唯一索引 `Store_active_unique`，迁移中手写，不由 Prisma 管理）。
- 这家店已在**当前租户**有有效绑定、但本次识别的 `shopType` 不同时（重新绑定或转移），拒绝并返回 409 `SHOP_TYPE_CHANGED`：
  - 提示卖家先在网页上解绑原来的店，再重新绑定
  - 解绑后原店保留历史数据；重新绑定生成新的店铺记录，带新的店铺类型，按新店回填
  - 不在原记录上直接改类型：历史订单的费用口径要保持当时的类型
- 这家店在**其他租户**名下时，转移照常进行：新租户新建的店铺记录用本次识别到的 `shopType`，原租户的记录和历史数据不变（实现时的代码审查修正：当前租户没法解绑别人的店，原来的规则会让转移永远失败）。运营方批准的转移沿用原记录的 `shopType`。

### A2. Order（003）——新增 lineNo

| 字段 | 类型 | 说明 |
|---|---|---|
| **lineNo** | string，默认 `''` | 子订单号；拼多多一笔订单一个商品，为空字符串 |

- 唯一键：`(storeId, orderNo)` → `(storeId, orderNo, lineNo)`。迁移时已有数据的 lineNo 补 `''`。
- `OrderProfit`、`OrderProfitComponent`、`OrderProfitEvent` 按 `orderId` 关联，不用改；另外冗余 `lineNo`，供查询和订单追溯页显示。

### A3. BillFlow（003）

- 不改结构。订单有多行时，利润引擎把能对上订单号的流水按行分摊（research R5）。
- 淘宝账单如果带子订单号【M0】，新增可空的 `lineNo` 直接对应，这一项等 M0 后再决定。

### A4. FeeRule（005）——新增 shopType

| 字段 | 类型 | 说明 |
|---|---|---|
| **shopType** | string? | 空表示这个平台的所有店铺类型；有值时只对该类型生效 |

- 匹配优先级：店铺 > 店铺类型 > 平台（全租户）> 平台默认值。
- 索引 `[tenantId, platform, feeKind]` 改为 `[tenantId, platform, shopType, feeKind]`。
- **查询修复**：读取租户覆盖值时必须带 `platform` 条件（现在不带，research R6）。

### A5. IngestBatch（003）

- `platform` 去掉默认值 `"PDD"`，始终从绑定取。
- 新增 `shopType string?`，从绑定复制，供按店铺类型查找报表规格（research R3）。

### A6. ExtensionErrorReport（003）——新增 platform

| 字段 | 类型 | 说明 |
|---|---|---|
| **platform** | string | 插件上报；旧版插件不带时按 `PDD` |

- 合并计数的唯一键加入 platform：`(tenantId, platform, kind, step, code, pluginVersion, windowStart)`。
- 告警中带上平台。

### A7. 不变的实体

- `PromoDaily`、`ProductDaily`、`PromoRealtimeSnapshot`、`SyncRoundSummary`、`StoreTransferAudit`：都能从 storeId 得到平台，不加字段。
- `PromoDaily.planType`：从枚举式取值改为字符串，合法取值由平台注册表的 `planTypes` 校验（拼多多仍是 `FULL_SITE`、`SEARCH`、`SCENE`；淘宝的取值【M0】）。

## B. 服务端平台注册表（代码，非数据库）

```text
PlatformDescriptor {
  platform: 'PDD' | 'TAOBAO'
  label: string                            // 拼多多 / 淘宝
  shopTypes: { value, label }[]            // 淘宝：TAOBAO 淘宝、TMALL 天猫；拼多多：[]
  subKinds: Record<ReportKind, string[]>   // 每类报表允许的子类
  planTypes: { value, label }[]            // 推广计划类型
  profit(shopType?): ProfitPlatform        // 费率默认值、可退还平台费、账单 / 退款类型映射
  feeLabel(feeKind, shopType?): string     // 费用项显示名
  registerReports(registry): void          // 报表规格（淘宝【M0】）
}
```

业务代码只通过 `platform(p)` / `platforms()` 取描述，不出现按平台的 if-else（宪章原则 V）。

## C. 共享规则包 `@pdd-profit/platform-rules`

| 部分 | 内容 |
|---|---|
| 通用 | `scanPii`、`mergePii`、`PII`（新增打码姓名规则）、`extractProvince`、`normalizeHeader` |
| `rules/pdd` | `RULES_VERSION`、`COLUMNS`、`STRIP`（拼多多，M0 前为空） |
| `rules/taobao` | `RULES_VERSION`、`COLUMNS`、`STRIP`（淘宝【M0】，可按店铺类型覆盖） |
| `rulesFor(platform)` | 按平台取上面两套之一 |

## D. 插件本地状态（002 data-model §A 的修改）

| 实体 | 修改 |
|---|---|
| StoreBinding | `platform: 'PDD' \| 'TAOBAO'`；新增 `shopType?`；缓存保留所有已支持平台的店铺；按 `(platform, platformStoreId)` 查找 |
| SyncJob | 新增 `platform`；`step()` 按它取适配器 |
| SchedulerState.platformLogin | 改为 `platformLogins: Record<'{platform}/{loginScope}', {state, loginUrl, checkedAt}>`；旧版本的单值读取时升级为 `'PDD/default'` |
| SchedulerState.pendingRound | 改为 `pendingRounds: Record<storeId, {platform, purpose}>`（多个平台的店可能同时在排队）；旧版本的单值读取时升级 |
| pausedKinds | 键不变（`{storeId}\|{targetKey}`）；暂停信息里的 `rulesVersion` 取该平台的规则版本 |
| StoreLock | 不变（按 storeId）；两个平台的店可以同时同步 |

旧版本存下的数据在读取时补默认值：`platform` 缺省为 `PDD`，`platformLogin` 旧的单值转成 `{PDD: {default: 旧值}}`。

## E. 利润费用项（005）

`FEE_KINDS` 按需增加淘宝的费用项，都是【M0】：

| 费用项（暂定） | 说明 |
|---|---|
| PAYMENT_FEE | 支付手续费（支付宝） |
| INSTALLMENT_FEE | 花呗分期手续费（卖家承担部分） |
| AFFILIATE_COMMISSION | 淘宝客佣金（如出现在账单中） |
| POINTS | 天猫积分 |

- 天猫按类目的技术服务费，沿用 `COMMISSION` 加类目覆盖（`FeeRule.categoryId`）。
- 显示名由平台描述的 `feeLabel` 给出。
- 退款时可否退还，由平台描述的 `refundableFeeKinds` 决定。
