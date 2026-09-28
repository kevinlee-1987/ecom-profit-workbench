---
description: "Task list for 001-tenant-auth"
---

# Tasks: 租户、账号与登录

**Input**: Design documents from `/specs/001-tenant-auth/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/

**Tests**: 需要写测试。本功能是宪章原则 II（多租户隔离）的来源，SC-002、SC-003 要求跨租户访问和撤销后的访问 100% 被拒绝；
每个故事都**先写测试，确认失败，再实现**。

**⛔ 执行门控**（宪章 2.0.0 原则 VI）：本功能不依赖 M0 实测结论，M0 前可以执行。实现顺序排在 005 核心、003 管道、004 之后。

**前置依赖**：
- 005：T001–T006（monorepo、decimal）、T013（tenant 守卫）、T021（worker）
- 003：T002（web 骨架）、T008（QuotaChecker 接口和 `assertNoStubsInProduction`）、T009（alert）、T025（`shared/events.ts`）
- 004：T003（最简页面外壳，由本功能 T022 替换）、T004（共享 outbox）

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可以并行（改的是不同文件，且不依赖未完成的任务）
- **[Story]**: US1–US7，与 spec.md 对应

---

## Phase 1: Setup

- [X] T001 在 `server/package.json` 中加入依赖：argon2、TOTP 库、腾讯云短信 SDK、腾讯云验证码 SDK。版本先用 Context7 核对后锁定
- [X] T002 [P] 在 `server/.env.example` 中加入 `PHONE_ENC_KEY`、`PHONE_HMAC_KEY`、`SMS_SENDER=console|tencent`、`TENCENT_SMS_*`、`CAPTCHA=allow|tencent`、`WECHAT_APPID`、`WECHAT_SECRET`、`AUTH_WECHAT_ENABLED`、`AUTH_ONE_TIME_LINK_ENABLED`、`EXTENSION_ID_ALLOWLIST`、`TERMS_VERSION`、`PRIVACY_VERSION`、`DEFAULT_PLAN=BETA`；实现 `server/src/auth/config.ts`：用 zod 校验这些配置，生产环境缺少必需项时启动失败
- [X] T003 [P] 在 `server/vitest.config.ts` 中加入 `tests/unit/{auth,tenancy}/**`、`tests/unit/shared/permissions.test.ts`、`tests/integration/{auth,tenancy}/**`

---

## Phase 2: Foundational

**Purpose**: 核心表、令牌与手机号加密、审计、通知、会话与会话解析、正式实现的注册表、权限矩阵、套餐种子、路由中间件

- [X] T004 在 `server/prisma/schema.prisma` 中新增 User、ConsentRecord、Session、Tenant、Membership、Plan、TenantPlan、AuditLog、Notification，字段与 data-model §1、§2、§5、§6 一致，执行 `prisma migrate dev --name auth_base`。在迁移 SQL 中手写以下约束：
  - User 的「phoneHash 唯一」「wechatUnionId 唯一（可空）」
  - Membership 的唯一键 (tenantId, userId)，以及部分唯一索引「每个租户恰好一个 OWNER」（`role = 'OWNER'` 时 tenantId 唯一）
  - Tenant.name「≤ 40 字符」，User.nickname「≤ 30 字符」
- [X] T005 [P] 实现 `server/src/auth/tokens.ts`：`generateToken()`（32 字节随机数，base32 编码）和 `hashToken()`（SHA-256）；同时编写 `server/tests/unit/auth/tokens.test.ts`
- [X] T006 [P] 实现 `server/src/auth/phone-crypto.ts`（research R14）：
  - `normalizePhone`：只接受中国大陆 11 位手机号，去掉 +86
  - `encryptPhone` / `decryptPhone`：AES-256-GCM
  - `phoneHash`：HMAC-SHA256
  - `maskPhone`：`138****1234`

  同时编写 `server/tests/unit/auth/phone-crypto.test.ts`
- [X] T007 [P] 实现 `server/src/shared/audit.ts` 的 `writeAudit(tx, {tenantId?, actorType, actorId, action, targetType, targetId, before?, after?, reason?})`：必须在调用方的事务中写入；before 和 after 中出现手机号格式的字符串时直接抛错（data-model §6「不能出现手机号明文」）。同时编写单元测试
- [X] T008 [P] 实现 `server/src/shared/notifications.ts` 的 `notify(tx, {tenantId, userId?, type, payload})`：写入 Notification，并通过 004 的 outbox 发出 `notify.requested`（contracts/events.md）
- [X] T009 实现 `server/src/auth/session.ts`（research R1）：
  - `createSession`、`validateSession`（7 天不活动过期，最多每 10 分钟更新一次 lastSeenAt）、`revokeSession`、`revokeAllForUser`、`setActiveTenant`
  - Cookie 工具：`sid` 为 `httpOnly; Secure; SameSite=Lax`
  - `assertSameOrigin(request)`：写请求校验 Origin 或 Referer

  同时编写 `server/tests/unit/auth/session.test.ts`，覆盖滑动过期和撤销
- [X] T010 实现 `server/src/auth/session-resolver.ts`（research R2），实现 003 的 `SessionResolver` 接口：由 `sid` 查出 Session，join Membership 和 User，返回 `{userId, tenantId, role}`；成员关系不存在时，清空 activeTenantId 并抛 401 `TENANT_ACCESS_REVOKED`；User.status 不是 ACTIVE 时抛 401 `USER_DISABLED`；**不做缓存**
- [X] T011 创建 `server/src/shared/providers.ts`：集中登记各个接口使用哪个实现（SessionResolver、DeviceTokenResolver、StoreBindingLookup、QuotaChecker、AdminAuth、PermissionChecker）。生产环境只能使用正式实现；替身只能在测试中显式注入。同时修改 003 T008 的 `assertNoStubsInProduction()`，让它读取这张登记表
- [X] T012 [P] 实现 `server/src/shared/permissions.ts`：权限矩阵和 action 列表与 contracts/permissions.md 完全一致，`PermissionChecker.can(scope, userId, action)` 按矩阵判断（`canManageCosts` 映射为 `cost.write`）；同时编写 `server/tests/unit/shared/permissions.test.ts`，每一格都有断言
- [X] T013 [P] 实现 `server/src/tenancy/plans.ts` 和 `server/prisma/seed.ts`：写入 Plan 种子数据 BETA、FREE、PAID_1、PAID_2、PAID_3，额度与 data-model §5 的表一致（FREE 为「maxStores 1、visibleDays 7、aiDiagnosisPerMonth 3、autoDiagnosisPerWeek 1」，所有套餐的 autoDiagnosisPerWeek 都是 1，供 007 使用）；实现 `getCurrentPlan(scope)`
- [X] T014 实现 `web/middleware.ts`（research R12）。它跑在边缘运行时、不能访问数据库，所以只做粗筛：
  - `(app)` 下的页面和业务 `/api/**` 必须带 `sid` 且不能带 `op_sid`
  - `/admin/**` 和 `/api/admin/**` 只接受 `op_sid`
  - 所有写请求校验 Origin 或 Referer

  真正的会话解析和校验由各个 Route Handler 调用 `SessionResolver` 或 `OperatorAuth` 完成：在 `web/lib/route-context.ts` 中提供 `withUser(handler)` 和 `withOperator(handler)` 两个包装函数，所有 Route Handler 都必须通过它们
- [X] T015 编写 `server/tests/integration/tenancy/isolation.test.ts`（这是基础用例，后面各故事都往里补充）：用户 A 的会话切换到不属于自己的租户返回 404；会话中的 activeTenantId 被篡改后，SessionResolver 拒绝；运营方会话访问业务接口返回 401

**Checkpoint**: 各故事可以开始

---

## Phase 3: User Story 1 - 手机验证码注册与登录 (Priority: P1) 🎯 MVP

**Goal**: 用验证码注册和登录；新用户自动获得租户并成为 OWNER；可以切换租户

**Independent Test**: quickstart 2.1、2.2；US1-1 到 US1-7

- [X] T016 [P] [US1] 编写 `server/tests/unit/auth/otp.test.ts`：验证码 5 分钟后失效；输错 5 次后作废；同一手机号 60 秒冷却、每小时 5 次；同一 IP 每天 20 次，超过后返回 CAPTCHA_REQUIRED
- [X] T017 [US1] 实现 `server/src/auth/otp.ts`（research R5）：Redis 键 `otp:{phoneHash}`（保存 codeHash 和 attempts，TTL 300 秒），以及 `otp:cooldown:{phoneHash}`、`otp:hour:{phoneHash}`、`otp:ip:{ip}:{yyyymmdd}` 三个限频键；让 T016 通过
- [X] T018 [P] [US1] 实现 `server/src/auth/sms/`：`SmsSender` 接口；`ConsoleSmsSender`，把验证码打印到控制台，只用于开发和测试；`TencentSmsSender`，模板 ID 走配置
- [X] T019 [P] [US1] 实现 `server/src/auth/captcha/`：`CaptchaVerifier` 接口，以及 `AllowCaptchaVerifier`（开发用）和 `TencentCaptchaVerifier`
- [X] T020 [US1] 实现 `server/src/auth/signup.ts` 的 `loginWithOtp(phone, code, acceptTerms?)`：
  - 新用户：必须带 acceptTerms，版本要与 `TERMS_VERSION` 和 `PRIVACY_VERSION` 一致，否则返回 TERMS_REQUIRED
  - 在一个事务中创建 User 和 2 条 ConsentRecord；**然后先查这个手机号有没有待接受的邀请**（T029 的 `acceptPendingInvitations`）：
    有邀请就加入邀请的租户，不新建租户（US1-6、FR-002）；
    没有邀请才创建 Tenant（名称为「{手机号后 4 位}的店铺」）、OWNER 类型的 Membership、TenantPlan（取 `DEFAULT_PLAN`）；最后写 AuditLog
  - T029 完成之前，邀请查询返回空列表，先保证没有邀请时的路径正确
  - 老用户：进入 lastTenantId 对应的租户
  - 最后创建 Session
  - 老用户每次登录时，也调用一次 `acceptPendingInvitations`，这样后来收到的邀请也能自动加入
- [X] T021 [US1] 实现 Route Handler：`web/app/api/auth/otp/send/route.ts`、`otp/verify/route.ts`、`logout/route.ts`、`logout-all/route.ts`、`switch-tenant/route.ts`，以及另建租户的 `web/app/api/tenants/route.ts`（POST，本人已拥有 5 个租户时返回 409 `TENANT_LIMIT`，FR-029），行为与 contracts/http-api.md 一致；在布局的租户切换菜单中加入「新建租户」
- [X] T022 [US1] 实现页面：
  - `web/app/(auth)/login/page.tsx`：手机号、验证码、服务端返回 428 时弹出人机验证、协议勾选和链接
  - 替换 004 T003 的最简外壳，实现真正的 `web/app/(app)/layout.tsx`：租户切换、通知入口、导航
- [X] T023 [US1] 编写 `server/tests/integration/auth/us1-otp-login.test.ts`：quickstart 2.1、2.2；属于多个租户的用户登录后进入上次使用的租户，并且可以切换；另建租户，以及拥有 5 个租户后返回 TENANT_LIMIT（US1-7）。US1-6（被邀请的新人不会得到空租户）在 T028 中验证

---

## Phase 4: User Story 2 - 微信扫码登录 (Priority: P2)

**Goal**: 扫码登录；第一次扫码时绑定手机号；已注册的用户可以绑定或解绑微信

**Independent Test**: US2-1 到 US2-3（用模拟的微信 OAuth 服务）

- [X] T024 [P] [US2] 编写 `server/tests/integration/auth/us2-wechat.test.ts`：在 `server/tests/fixtures/auth/mock-wechat.ts` 中模拟授权码换 unionid；覆盖 US2-1（新手机号、已注册的手机号两种情况）、US2-2、US2-3；state 不一致时拒绝；`AUTH_WECHAT_ENABLED = false` 时入口返回 404
- [X] T025 [US2] 实现 `server/src/auth/wechat.ts`（research R6）：`start()` 生成 state 并存入 Redis（10 分钟）；`callback(code, state)` 换取 unionid；没有绑定过的 unionid 暂存为 10 分钟有效的绑定会话；`bindPhone(bindSession, phone, code, acceptTerms?)` 复用 T020 的注册和登录逻辑
- [X] T026 [US2] 实现 Route Handler `web/app/api/auth/wechat/{start,callback,bind-phone}/route.ts` 和 `web/app/api/me/wechat/unbind/route.ts`；在登录页加入扫码入口（受 `AUTH_WECHAT_ENABLED` 控制）；实现 `web/app/(auth)/login/bind-phone/page.tsx`

---

## Phase 5: User Story 3 - 邀请成员与角色 (Priority: P3)

**Goal**: 按手机号邀请成员并分配角色；移除成员后立即失效；可以转让所有权

**Independent Test**: quickstart 2.4；US3-1 到 US3-5

- [X] T027 [US3] 在 `server/prisma/schema.prisma` 中新增 Invitation（「7 天有效」，status 为 `PENDING, ACCEPTED, REVOKED, EXPIRED`）和 OwnershipTransfer（status 为 `PENDING, ACCEPTED, CANCELLED`），执行 `prisma migrate dev --name auth_members`
- [X] T028 [P] [US3] 编写 `server/tests/integration/tenancy/us3-members.test.ts`：
  - US3-1 到 US3-4
  - US1-6：被邀请的新手机号第一次登录后，只属于邀请他的租户，没有多出一个空租户
  - FR-030：移除 OWNER、修改 OWNER 自己的角色都被拒绝
  - ADMIN 不能移除 OWNER 或其他 ADMIN
  - 被移除的成员，下一次请求返回 401，他在这个租户的设备令牌也失效（SC-003）
  - US3-5：VIEWER 能看到全部店铺
- [X] T029 [US3] 实现 `server/src/tenancy/membership.ts`：
  - `invite`、`revokeInvitation`、`acceptPendingInvitations(tx, userId, phoneHash)`：返回加入的租户列表，由 T020 在注册和每次登录时调用
  - `changeRole`：不能修改 OWNER 的角色；OWNER 不能被移除（FR-030）
  - `removeMember`：在一个事务中删除 Membership，清空这个用户在该租户下所有会话的 activeTenantId，撤销他在该租户的全部 DeviceToken（T041 实现 DeviceToken 之前先预留调用位置），并写 AuditLog
  - `requestOwnershipTransfer`、`acceptOwnershipTransfer`：在一个事务中交换角色、更新 Tenant.ownerUserId，并写 AuditLog

  每个操作都先调用 `PermissionChecker.can`
- [X] T030 [US3] 实现 Route Handler `web/app/api/tenants/current/**`（成员、邀请、所有权转让、租户改名），以及页面 `web/app/(app)/settings/members/page.tsx`
- [X] T031 [US3] 在 T015 中补充成员相关的跨租户用例：租户 B 的 ADMIN 不能邀请、移除租户 A 的成员

---

## Phase 6: User Story 4 - 店铺绑定、转移与解绑 (Priority: P4)

**Goal**: 同一家店同时只属于一个租户；转移时新建店铺记录，并有通知、审计和冷却期；解绑后可以删除数据（30 天内可撤销）

**Independent Test**: quickstart 2.6、2.7；US4-1 到 US4-5

- [X] T032 [US4] 在 `server/prisma/schema.prisma` 中新增 Store、StoreTransferAudit 和 PurgeAck（`tenantId, storeId?, module: ingest | costs | profit | diagnosis, ackedAt`，唯一键 (tenantId, storeId, module)），字段与 data-model §3 一致，执行 `prisma migrate dev --name tenancy_stores`。在迁移 SQL 中手写：
  - 部分唯一索引「`status = 'ACTIVE'` 时 (platform, platformStoreId) 唯一」
  - 索引 StoreTransferAudit (platform, platformStoreId, at DESC)
- [X] T033 [P] [US4] 编写 `server/tests/unit/tenancy/store-state.test.ts`：店铺状态机中的所有合法和非法迁移；冷却期边界（6 天 23 小时算在冷却期内，7 天整不算）
- [X] T034 [US4] 实现 `server/src/tenancy/store.ts`（research R9、R10）：
  - `bind`：先调用 `can('store.bind')` 和 `QuotaChecker.checkBind`；同一租户重复绑定时幂等；被其他租户绑定时返回 409 `BOUND_TO_OTHER_TENANT`，处于冷却期时返回 `TRANSFER_COOLDOWN`；同一账号每小时超过 10 次时返回 429
  - `transfer`：在一个事务中把原 Store 改为 TRANSFERRED_OUT，新建一条 ACTIVE 的 Store（新的 storeId），写 StoreTransferAudit、AuditLog，调用 `notify` 通知原租户，并通过 outbox 发出 `store.transferred`
  - `unbind(deleteData)`：选择保留数据时改为 UNBOUND；选择删除时改为 PENDING_DELETE，设置 deleteAfter = 当前时间 + 30 天、syncEnabled = false，并 notify
  - `cancelDelete`：恢复为 UNBOUND
  - `approveTransferByOperator`：供 T054 的运营方接口使用
- [X] T035 [US4] 实现 `server/src/tenancy/store-lookup.ts`，这是 003 `StoreBindingLookup` 的正式实现：只有 storeId 属于 scope.tenantId、status = ACTIVE、syncEnabled = true，并且 platformStoreId 与记录一致时才放行，否则分别返回 404、409 STORE_BINDING_MISMATCH 或 403 SYNC_PAUSED；在 T011 的登记表中注册
- [X] T036 [US4] 实现 `server/src/tenancy/purge.ts`：
  - 每天运行的任务 `tenant.purge-due`：找出 deleteAfter 已到期的 PENDING_DELETE 店铺，通过 outbox 发出 `store.purge {tenantId, storeId}`
  - `purgeAck(tenantId, storeId, module)`：写入 PurgeAck；ingest、costs、profit、diagnosis 四个模块都确认后，设置 Store.purgedAt 并写 AuditLog `store.purged`
  - 超过 24 小时仍有模块没有确认时告警
  - 在 `server/src/worker.ts` 中注册
- [X] T037 [US4] 实现 Route Handler `web/app/api/stores/**`（按 contracts/http-api.md 的「店铺」一节，同时支持会话和设备令牌两种身份），以及页面 `web/app/(app)/settings/stores/page.tsx`：店铺列表、解绑（可选择是否删除数据，并写明 30 天内可以撤销）、撤销删除
- [X] T038 [US4] 编写 `server/tests/integration/tenancy/us4-stores.test.ts`：quickstart 2.6、2.7；转移后 1 分钟内原租户的 Notification 已写入、`store.transferred` 已发出（SC-004）；把 003、004、005、007 的 purge 处理替换为桩，检查四个模块都 ack 之后才设置 purgedAt；重复投递同一个 purge 事件时幂等

---

## Phase 7: User Story 5 - 插件设备令牌 (Priority: P5)

**Goal**: 在 connect 页面签发令牌；可以查看和撤销；30 天不用即过期；按令牌确定租户

**Independent Test**: quickstart 2.5；US5-1 到 US5-4

- [X] T039 [US5] 在 `server/prisma/schema.prisma` 中新增 DeviceToken，字段与 data-model §4 一致（deviceLabel「≤ 40」），执行 `prisma migrate dev --name auth_devices`
- [X] T040 [P] [US5] 编写 `server/tests/integration/auth/us5-devices.test.ts`：
  - US5-1 到 US5-4
  - 不在白名单中的 extensionId 被拒绝
  - 令牌明文只在签发时返回一次
  - 成员被移除后，他的设备令牌失效（与 T029 联动）
  - VIEWER 的令牌调用上传或绑定接口返回 403 `FORBIDDEN_ROLE`
- [X] T041 [US5] 实现 `server/src/auth/device-token.ts` 和 `server/src/auth/device-token-resolver.ts`（research R3）：
  - `issue(session, {extensionId, tenantId, deviceLabel})`：extensionId 必须在 `EXTENSION_ID_ALLOWLIST` 中，tenantId 必须是本人所属的租户
  - `resolve(bearer)`：已撤销、已过期、成员关系不存在或用户已停用时返回 401；每次使用把有效期延长 30 天（最多每 10 分钟写一次库）
  - `revoke`、`revokeAllForMember`（供 T029 调用）

  在 T011 的登记表中注册
- [X] T042 [US5] 实现：
  - Route Handler `web/app/api/devices/**`
  - connect 页面 `web/app/extension/connect/page.tsx`：属于多个租户时先选择租户；签发后调用 `chrome.runtime.sendMessage(ext, {type: 'DEVICE_TOKEN', token})`
  - 设备管理页 `web/app/(app)/settings/devices/page.tsx`
- [X] T043 [US5] 在 T015 中补充用例：用租户 A 的设备令牌访问租户 B 的店铺，返回 404

---

## Phase 8: User Story 6 - 套餐与配额 (Priority: P6)

**Goal**: 套餐决定店铺数、可查看天数、AI 体检次数、全量重建次数和上传频率；配额原子扣减；降级后超出上限的店铺暂停同步

**Independent Test**: quickstart 2.8；US6-1 到 US6-3

- [X] T044 [P] [US6] 编写 `server/tests/unit/tenancy/quota.test.ts`（实际放在集成测试 us6-plans.test.ts：并发原子扣减需要真实数据库）：20 个并发请求扣减额度为 3 的配额时，恰好 3 个成功；每月 1 日重置；BETA 套餐不限；运营方发起的操作（带 `operatorInitiated` 标记）不计配额
- [X] T045 [US6] 实现 `server/src/tenancy/quota.ts`，这是 `QuotaChecker` 的正式实现（research R11）：
  - `checkBind`：按店铺数上限
  - `checkUpload`：店铺为 ACTIVE 且 syncEnabled，并且没有超过每小时的上传频率（Redis）
  - `checkRebuild`：用 UsageCounter 原子扣减 `UPDATE ... WHERE count < limit RETURNING`
  - `peekAiDiagnosis`：只检查本月剩余次数，不扣减，返回 resetAt；`consumeAiDiagnosis(scope, tx)`：在调用方的事务中原子扣减（007 research R6）
  - `checkAutoDiagnosis`：按 `autoDiagnosisPerWeek` 以自然周（北京时间周一开始）为周期原子扣减

  在 T011 的登记表中注册
- [X] T046 [P] [US6] 实现 `server/src/tenancy/visible-from.ts` 的 `visibleFrom(scope)`：返回「今天 − visibleDays + 1」，visibleDays 不限时返回 null；供 005 T083 和 006 使用
- [X] T047 [US6] 实现 `server/src/tenancy/plan-change.ts`：
  - `setPlan(tenantId, planCode, effectiveFrom, operatorId, reason)`：写 TenantPlan 和 AuditLog，并通过 outbox 发出 `plan.changed`
  - 订阅 `plan.changed`：降级后店铺数超过上限时，只保留最早绑定的 maxStores 家店继续同步，其余设为 syncEnabled = false，并 notify 所有者 `SYNC_PAUSED_BY_PLAN`
  - `selectSyncStores(scope, storeIds)`：对应 `POST /api/stores/sync-selection`，数量不能超过上限
- [X] T048 [US6] 实现 Route Handler `web/app/api/tenants/current/plan/route.ts`，以及页面 `web/app/(app)/settings/plan/page.tsx`：当前套餐、用量、可查看的最早日期，降级后在这里选择保留同步的店铺
- [X] T049 [US6] 编写 `server/tests/integration/tenancy/us6-plans.test.ts`：quickstart 2.8；US6-2（AI 体检次数用完后返回下次重置的日期）

---

## Phase 9: User Story 7 - 运营方后台 (Priority: P7)

**Goal**: 独立身份，必须 TOTP；可以设置套餐、批准冷却期内的转移、发放一次性登录链接、查看审计日志；看不到经营数据

**Independent Test**: quickstart 2.3、2.9；US7-1 到 US7-3

- [X] T050 [US7] 在 `server/prisma/schema.prisma` 中新增 OperatorAccount、OperatorSession（带 totpVerifiedAt）、OneTimeLoginLink（「24 小时有效、只能使用一次」），字段与 data-model §1 一致，执行 `prisma migrate dev --name auth_operator`
- [X] T051 [P] [US7] 编写 `server/tests/integration/auth/us7-operator.test.ts`：
  - 没有通过 TOTP 的运营方会话不能访问后台
  - US7-1 到 US7-3
  - 运营方会话访问 `/api/profit/*`、`/api/costs/*`、`/api/ingest/batches/*` 都返回 401（FR-027）
  - 一次性链接：可以登录一次；第二次使用或超过 24 小时都失效；`AUTH_ONE_TIME_LINK_ENABLED = false` 时返回 404
  - 每个运营操作都写了 AuditLog
- [X] T052 [US7] 实现 `server/src/auth/operator-auth.ts`（密码使用 argon2id，二次验证使用 TOTP，会话 Cookie 为 `op_sid`），这是 003 `AdminAuth` 的正式实现，在 T011 的登记表中注册；另写一个命令行脚本 `server/scripts/create-operator.ts`，用于创建运营方账号并生成 TOTP 密钥（只打印一次）
- [X] T053 [US7] 实现 `server/src/auth/one-time-link.ts`（research R7）：
  - `issue(operator, phone, tenantName?, consentConfirmed)`：必须确认 consentConfirmed，否则拒绝；写 AuditLog `login_link.issue`
  - `consume(token, acceptTerms)`：只能使用一次；**必须带上用户本人的 acceptTerms**，否则返回 TERMS_REQUIRED；手机号还没有账号时，按 T020 的规则创建用户（有邀请就加入，没有就建租户）

  实现页面 `web/app/login/link/page.tsx`（先显示协议，用户勾选同意后才调用 `POST /api/auth/link/consume`），以及对应的 Route Handler
- [X] T054 [US7] 实现运营方的 Route Handler `web/app/api/admin/{auth,tenants,login-links,store-transfers,audit-logs,users}/**`（其中 `users/:userId/disable` 和 `enable`：停用时在一个事务中删除该用户的全部会话、撤销全部设备令牌，并写 AuditLog），行为与 contracts/http-api.md 的「运营方后台」一节一致；设置套餐调用 T047，批准转移调用 T034 的 `approveTransferByOperator`；租户列表中只显示脱敏手机号，不包含任何经营数据
- [X] T055 [US7] 实现运营后台页面 `web/app/(admin)/admin/`：登录和 TOTP、租户列表和套餐设置、发放一次性链接、冷却期内的转移、审计日志查询

---

## Phase 10: Polish & Cross-Cutting

- [X] T056 [P] 实现账号设置：`web/app/api/me/**`（资料、更换手机号需验证新旧两个号码并在成功后撤销全部会话、注销账号时本人是所有者则返回 409 `OWNS_TENANT`、通知列表和已读），以及页面 `web/app/(app)/settings/account/page.tsx` 和通知中心；同时编写集成测试
- [X] T057 实现注销租户：`POST /api/tenants/current/delete` 和 `.../cancel`，把租户改为 PENDING_DELETE 并设置 deleteAfter；到期后，先对全部店铺走 T036 的 purge 流程，再通过 outbox 发出 `tenant.purge`，删除成员、邀请、设备令牌、会话中的 activeTenantId，AuditLog 保留；同时编写集成测试
- [ ] T058 按 contracts/stub-replacements.md 逐项替换替身：在 T011 的登记表中切换为正式实现，连接真实服务端重跑 002–005 的集成测试和端到端测试；把 002 T042、003 T062、004 T045、005 T077、006 T066、007 T058 标记为完成；在生产配置下启动 web 和 worker，确认 `assertNoStubsInProduction` 没有报错（SC-006）
  - 2026-09-27 进度：003 T062、004 T045、005 T077 已替换并标记完成；`web/lib/admin.ts` 改为生产环境不创建开发令牌替身；`server/tests/integration/auth/no-stubs.test.ts` 按生产配置组装依赖，确认替身登记表为空。仍待：002 T042（插件端到端，M0 后）；006 T066、007 T058 已完成
- [X] T059 [P] 编写 `server/src/auth/README.md` 和 `server/src/tenancy/README.md`：说明身份的来源（会话、设备令牌、运营方会话）、权限矩阵的维护方式、店铺状态机、删除流程和 purge 确认、套餐额度的配置方式；在 `docs/deploy.md` 中补充短信签名、微信开放平台、运营方账号的初始化步骤
- [ ] T060 按 `specs/001-tenant-auth/quickstart.md` 的第 1–2 节逐项验证，把结果记录到本文件末尾；资质就绪后，按第 3 节完成人工验收（SC-001）
- [X] T061 [P] 编写 `server/tests/integration/auth/write-endpoints-guarded.test.ts`（实际放在 `web/tests/api/write-endpoints-guarded.test.ts`：Route Handler 在 web 包中，server 不能引用）（research R8）：枚举 `web/app/api/**` 下所有带 POST、PUT、PATCH、DELETE 的 Route Handler，用 VIEWER 身份逐个调用，断言都返回 403，只有 permissions.md 中允许 VIEWER 的 action 例外；另外，没有经过 `withUser` 或 `withOperator` 包装的 Route Handler 直接判为测试失败
- [X] T062 [P] 编写 `server/tests/integration/auth/audit-coverage.test.ts`（SC-005）：对 data-model §6 列出的每个 AuditLog action 执行一次对应操作，断言都恰好写入一条 AuditLog，并且 before 和 after 中没有手机号明文
- [X] T063 运行 `/code-review high` 和 `/security-review`（本功能是身份和租户隔离的根基），修复发现的问题；如果行为有变化，同步更新 contracts 和 002–005 中相关的描述
  - 结果（2026-09-27）：`/code-review high`（ded7bbb..8171ce8）10 条问题已修复（bf359cb、3e335b4）；安全审查（ded7bbb..3e335b4，按模块 5 路并行）发现 2 条——登录后 `next` 开放重定向、订单追溯不受可查看范围限制——已修复并补测试。低于门槛未修：未登录可判断手机号是否已注册（otp/verify 的 TERMS_REQUIRED 与 OTP_INVALID 区别）——2026-09-28 已修：otp/verify、wechat/bind-phone、更换手机号都改为先校验验证码再返回与账号状态有关的结果，并补账号枚举测试

---

## Dependencies & Execution Order

```text
005/003/004 的基础任务 ──▶ Phase 1 ──▶ Phase 2 ──▶ US1（MVP）──┬──▶ US2
                                                             ├──▶ US3 ──▶ US5（移除成员时要撤销设备令牌）
                                                             ├──▶ US4 ──▶ US6（降级依赖店铺）
                                                             └──▶ US7（依赖 US4 的转移、US6 的套餐设置）
                                                                        └──▶ Phase 10（T058 替换替身）
```

- **内测最小集合**：US1、US4、US5，加上 US7 中的 T050、T052、T053、T054（一次性链接和套餐设置）。资质就绪之前，靠一次性链接登录。
- 以下任务都会修改 `schema.prisma`，必须依次执行：T004、T027、T032、T039、T050。
- 以下任务都会修改 `providers.ts`，必须依次执行：T011、T035、T041、T045、T052。
- T029 中「撤销设备令牌」的调用，要等 T041 完成后才能接上。

## Parallel Examples

```text
# Phase 2：
T005 tokens | T006 phone-crypto | T007 audit | T008 notifications | T012 permissions | T013 plans

# US1 完成后，可以同时进行：
US2（T024–T026） | US3（T027–T031） | US4（T032–T038）
```

## Implementation Strategy

1. **现在（M0）**：不执行任何任务。并行去办资质：公司主体、腾讯云短信签名和模板、微信开放平台网站应用认证，都要在 M2 之前准备好。
2. **M0 通过后的顺序**：005 基础 → 003 → 004 → 002 都先用替身开发。**M2 内测之前**做 001：Phase 1–2 → US1 → US4 → US5 → US7（一次性链接）→ T058 替换替身，满足内测条件；
   然后做 US3、US6、US2（资质到位后）以及其余收尾任务。

## Notes

- 共 63 个任务
- 所有写操作都在一个事务中完成，同时写 AuditLog（以及需要时的 outbox 事件）
- 日志、AuditLog、运营后台中只出现脱敏手机号

---

## Quickstart 验证记录（T060）

**2026-09-27**，本地测试库（docker compose `pdd-profit-test`）：

| 节 | 命令 / 测试 | 结果 |
|---|---|---|
| 1 单元测试 | `vitest --project unit tests/unit/auth tests/unit/tenancy tests/unit/shared/permissions.test.ts` | 5 个文件、51 个用例通过 |
| 2 集成测试 | `vitest --project integration tests/integration/auth tests/integration/tenancy`（另加 `profit/quota.test.ts`） | 12 个文件、49 个用例通过 |
| 2 路由覆盖 | `web` 的 `vitest`（含 `write-endpoints-guarded.test.ts`） | 5 个文件、16 个用例通过 |

§2 各场景对应的测试：

1. 注册与 TERMS_REQUIRED：`us1-otp-login.test.ts`
2. 验证码限频与作废：`tests/unit/auth/otp.test.ts`
3. 运营方登录 → 一次性链接 → 再用一次已失效：`us7-operator.test.ts`
4. VIEWER 写接口 403：`web/tests/api/write-endpoints-guarded.test.ts`；移除成员后 401、设备令牌失效：`us3-members.test.ts`、`us5-devices.test.ts`
5. 设备令牌签发、撤销、30 天过期：`us5-devices.test.ts`
6. 绑定、转移、冷却期与运营方批准：`us4-stores.test.ts`；B 查 A 的旧 storeId：店铺归属由 `StoreBindingLookup` 判断，005 查询、003 状态、004 成本对不属于本租户的 storeId 返回 404（各功能的跨租户测试）
7. 删除、撤销、到期 purge：`us4-stores.test.ts`；注销租户：`tenant-delete.test.ts`
8. FREE 店铺上限、降级只保留 1 家同步、visibleFrom 计算：`us6-plans.test.ts`。**利润查询按 visibleFrom 截取尚未接入**，由 005 T083 / 006 T066 完成后补验
9. 运营方会话访问业务接口 401：`us1-otp-login.test.ts`；运营方接口拒绝业务会话：`write-endpoints-guarded.test.ts`
10. 生产配置下没有替身：`no-stubs.test.ts`；002 端到端待 M0 后（002 T042）

§3 人工验收（真实手机号、微信，SC-001）：等短信签名和微信开放平台资质就绪后进行。
