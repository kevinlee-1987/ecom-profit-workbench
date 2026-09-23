# Implementation Plan: 租户、账号与登录

**Branch**: `001-tenant-auth` | **Date**: 2026-09-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-tenant-auth/spec.md`

## Summary

自建账号体系：
- **登录**：手机验证码（腾讯云短信）和微信开放平台扫码两种方式；资质就绪前，内测使用运营方发放的一次性登录链接。
- **会话和插件凭证**：都是服务端保存的随机令牌（只存哈希），可以立即撤销；每次请求都校验成员关系。
- **租户与权限**：一个用户可以属于多个租户，角色为 OWNER、ADMIN、VIEWER，权限矩阵写在代码中。
- **店铺转移**：转移时为新租户新建一条店铺记录，历史数据天然隔离。删除先标记为待删除，30 天后通过 `store.purge` 事件由各模块删除自己的数据。
- **套餐与配额**：套餐由种子数据定义，配额原子扣减，查询按套餐的可查看天数截取。
- **运营方后台**：独立身份，必须通过 TOTP 二次验证，从机制上看不到经营数据。
- 本功能提供 002–005 所有替身的正式实现（contracts/stub-replacements.md）。

## Technical Context

**Language/Version**: TypeScript（严格模式），Node.js 22 LTS

**Primary Dependencies**: Next.js（Route Handler 和页面）、Prisma、Redis、argon2（运营方密码）、TOTP 库、腾讯云短信 SDK、腾讯云验证码、微信开放平台 OAuth（依赖版本在 M1 开工时核对）

**Storage**: PostgreSQL（身份、租户、店铺、令牌、套餐、审计、通知）；Redis（验证码、限频、上传频率）

**Testing**: Vitest（单元测试和集成测试）；替身替换后重跑 002–005 的全部测试

**Target Platform**: 与 003 相同

**Project Type**: Web 服务 + 页面（登录、成员、店铺、设备、套餐、通知、运营后台）

**Performance Goals**: 注册和登录流程不超过 1 分钟（SC-001，含短信到达时间）；每次请求的会话和成员关系校验只增加一次主键查询

**Constraints**: tenantId 只来自服务端会话或设备令牌；手机号加密存储、展示时脱敏；运营方会话不能访问业务接口；删除可以撤销，30 天后执行

**Scale/Scope**: MVP 期间约 50 个租户、200 个用户、500 个设备令牌

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读 / 隐私 | 卖家的手机号加密存储、展示脱敏，记录同意（R14）；本功能不接触买家信息；运营方看不到经营数据 | ✅ |
| II 多租户隔离 | 本功能**就是**租户隔离的来源：tenantId 只来自会话或设备令牌；每次请求都校验成员关系（R2）；转移时新建店铺记录，从根上隔离历史数据（R9）；配额原子扣减（R11）；运营方操作不计配额但写审计日志（宪章 1.0.2）；有跨租户负向测试（quickstart 2.6、2.9） | ✅ |
| III 精度与可追溯 | 不涉及金额计算；所有身份、店铺、套餐变更都写入统一的审计日志（R13） | ✅ |
| IV 防改版 | 不解析平台报表 | ✅（不适用） |
| V 适配器 | Store 带 platform 字段，唯一性按 (platform, platformStoreId) 计算，接入新平台不用改结构 | ✅ |
| VI 阶段门控 | 只产出设计文档；PRD 定的是自建登录，没有扩大范围（不做在线支付，FR-025） | ✅ |

**Post-Design 复核**：User、Plan、OperatorAccount 等身份和配置表不带 tenantId。这不违反原则 II：原则 II 约束的是「业务表」，
而这些表本身就是隔离的依据，并且只有认证层会访问它们。复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/001-tenant-auth/
├── plan.md
├── research.md          # R1–R15
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── http-api.md
│   ├── permissions.md
│   ├── events.md
│   └── stub-replacements.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
server/
├── prisma/schema.prisma            # User, ConsentRecord, Session, OneTimeLoginLink, OperatorAccount, OperatorSession,
│                                   #   Tenant, Membership, Invitation, OwnershipTransfer, Store, StoreTransferAudit,
│                                   #   DeviceToken, Plan, TenantPlan, UsageCounter, AuditLog, Notification
├── src/
│   ├── auth/                       # tokens, session, session-resolver, device-token-resolver, otp, sms/, captcha/,
│   │                               #   wechat, one-time-link, operator-auth, totp, phone-crypto
│   ├── tenancy/                    # tenant, membership, invitation, ownership, store (状态机、转移、删除),
│   │                               #   store-lookup, quota, plans (种子数据), visible-from, purge (到期任务 + ack)
│   ├── shared/
│   │   ├── permissions.ts          # 权限矩阵 + PermissionChecker 正式实现
│   │   ├── audit.ts                # AuditLog 写入
│   │   └── notifications.ts
│   └── ...
└── tests/{unit,integration}/{auth,tenancy}/
web/
├── middleware.ts                   # 边缘运行时，只做粗筛：Cookie 类型与路由是否匹配、请求来源；真正的会话校验在 Route Handler 中（R12）
├── app/(auth)/login/**, app/(auth)/login/bind-phone, app/login/link
├── app/(app)/layout.tsx            # 替换 004 T003 的最简外壳：租户切换、通知、导航
├── app/(app)/settings/{members,stores,devices,plan,account}/
├── app/extension/connect/page.tsx
├── app/(admin)/admin/**            # 运营后台
└── app/api/{auth,me,tenants,stores,devices,admin}/**
```

**Structure Decision**: 沿用 pnpm workspace。`auth/` 负责「你是谁」，`tenancy/` 负责「你属于哪里、能用多少」，
`shared/permissions.ts` 负责「你能做什么」。其他模块只通过 contracts/stub-replacements.md 中的接口使用它们。

**跨功能影响**（本次一并同步到各功能的 tasks）：
- **003**：
  - R10 和 T059：原始文件的删除改为由 `store.purge` 事件触发
  - 新增 purge 处理任务：删除结构化数据和原始文件，并调用 ack
  - 在 `shared/events.ts` 的订阅表中登记 `store.purge`、`tenant.purge`
  - T057 的 AdminAuditLog 在 001 实现时迁移到 AuditLog
- **004**：新增 purge 处理任务：删除店铺级成本、SkuCatalog、SellerFeeConfig、导入批次；`tenant.purge` 时还要删除共用成本
- **005**：
  - 新增 purge 处理任务：删除全部利润结果
  - T041 的查询统一按 `visibleFrom` 截取（FR-023）
- **002**：只读成员连接的插件同步时会收到 403，插件要提示「请让管理员连接插件」

## Complexity Tracking

> 宪章检查没有违规项，本节不需要填写。
