# Research: 租户、账号与登录

**Feature**: 001-tenant-auth | **Date**: 2026-09-23

沿用 005 research 的 R1（workspace）和 R12（租户隔离两层防护）、003 R13（web 骨架）、003 的 `shared/events.ts`，
以及 004 的 `shared/outbox.ts`。

---

## R1. 自建会话：服务端保存的随机令牌

- **Decision**: 登录成功后生成 32 字节的随机令牌，放进 `httpOnly; Secure; SameSite=Lax` 的 Cookie `sid`；
  数据库只保存令牌的 SHA-256 哈希（Session 表）。
  - 7 天不活动就过期；为了减少写库，最多每 10 分钟更新一次 lastSeenAt
  - Session 中记录 `activeTenantId`，切换租户时只改这一个字段
  - 「退出所有设备」、更换手机号、停用用户时，删除该用户的全部 Session
  - 所有写请求都校验 Origin 或 Referer，防 CSRF
- **Rationale**: FR-005 和 SC-003 要求撤销后下一次请求立即生效，只有服务端保存的会话能做到；
  CLAUDE.md 定的是「自建，不用 Clerk」；需求很简单，不值得为此引入 Auth.js 这类框架，还要让它去适配短信登录。
- **Alternatives**: JWT（过期前无法撤销）；Auth.js（没有现成的短信和微信网站登录，要改造的地方比自己写还多）。

## R2. 每次请求都校验成员关系

- **Decision**: `SessionResolver.resolve(request)` 查 Session，再 join Membership（tenantId = activeTenantId、userId、未删除），
  返回 `{userId, tenantId, role}`。找不到成员关系时，返回 401 `TENANT_ACCESS_REVOKED`，并清空 activeTenantId；
  用户状态不是 ACTIVE（已被停用或删除）时，返回 401 `USER_DISABLED`。**不做缓存。**
- **Rationale**: 成员被移除后，下一次请求就要被拒绝（US3-3、SC-003）；这是一次主键 join，开销可以忽略。

## R3. 插件设备令牌

- **Decision**: 做法与 R1 相同，是随机令牌加哈希存储的 DeviceToken，带 tenantId、userId、deviceLabel、expiresAt，
  有效期 30 天，每次使用延长（FR-019）。插件请求带 `Authorization: Bearer`。
  - `DeviceTokenResolver` 每次请求都校验：令牌没有撤销、没有过期、成员关系还在
  - connect 流程：插件打开 `/extension/connect?ext=<extensionId>`；页面检查 extensionId 在白名单中 → 用户登录并选择租户 →
    点「确认连接」→ 服务端签发令牌 → 页面通过 `chrome.runtime.sendMessage(extId, {type: 'DEVICE_TOKEN', token})` 交给插件（002 R9）
  - 令牌明文只在签发的这一次出现，不在网页上显示
- **Rationale**: 满足 002 R9 和 FR-018 到 FR-020；只接受白名单中的 extensionId，防止恶意插件骗取令牌。

## R4. 短信：腾讯云短信（通过接口隔离）

- **Decision**: 定义 `SmsSender` 接口，生产环境用腾讯云短信（和 COS 同一个云账号，结算方便），开发环境用打印到控制台的替身。
  需要以公司主体申请短信签名和验证码模板，资质就绪前用 FR-004 的一次性链接。
- **Alternatives**: 阿里云短信（功能相当；因为 COS 选了腾讯云，所以统一用腾讯云）。

## R5. 验证码与防刷

- **Decision**:
  - Redis 键 `otp:{phoneHash}` 保存 `{codeHash, attempts}`，TTL 5 分钟；连续输错 5 次就删除这个键
  - 限频：`otp:cooldown:{phoneHash}` 60 秒；`otp:hour:{phoneHash}` 每小时 5 次；`otp:ip:{ip}:{yyyymmdd}` 每天 20 次（FR-001）
  - 同一个 IP 超过每天 20 次后，必须先通过人机验证。人机验证通过 `CaptchaVerifier` 接口接入腾讯云验证码，开发环境用放行的替身
- **Rationale**: 验证码本来就是短期数据，放在 Redis 里并用 TTL 过期，最简单。

## R6. 微信扫码：微信开放平台「网站应用」

- **Decision**: 使用标准的 OAuth2 授权码流程（`snsapi_login`），用 `state` 防 CSRF，拿到 unionid 后按 unionid 找用户。
  - 第一次扫码时，把 unionid 暂存在一次性的绑定会话里（10 分钟），要求用户用验证码绑定手机号（US2-1）
  - 需要以公司主体做开放平台认证；资质就绪前，登录页不显示扫码入口（由功能开关 `AUTH_WECHAT_ENABLED` 控制）
- **Alternatives**: 公众号「关注即登录」（需要额外的服务号，流程也更绕）。

## R7. 一次性登录链接（内测，FR-004）

- **Decision**: 运营方在后台为某个手机号生成 32 字节的随机令牌，数据库只存哈希，24 小时有效，只能使用一次；
  登录入口是 `/login/link?t=`。
  - 打开链接后先显示协议页，**用户本人勾选同意**后才建立会话；如果这个手机号还没有账号，按 FR-002 创建用户（有邀请就加入，没有就建租户）。
    运营方发放链接时勾选的「已线下沟通」只作为补充记录，写入审计日志，不代替用户本人的同意
  - 功能开关 `AUTH_ONE_TIME_LINK_ENABLED` 在资质就绪后关闭
- **Rationale**: 内测只有 5 个种子用户，这个办法不会被资质审批卡住；单次使用、绑定手机号、写审计日志，把风险控制住。

## R8. 角色与权限

- **Decision**: 权限矩阵写在代码中（`shared/permissions.ts`，契约见 contracts/permissions.md），角色为 OWNER、ADMIN、VIEWER。
  - `PermissionChecker.can(scope, userId, action)` 按矩阵判断，004 中的 `canManageCosts` 映射为 `can(..., 'cost.write')`
  - 每个写接口在服务层调用它，另有一个测试扫描所有写接口，确认都做了权限校验
- **Rationale**: 三个角色的矩阵很小，不需要可配置的 RBAC。

## R9. 店铺：转移时建一条新的店铺记录

- **Decision**: 001 负责 Store 表：`id`（系统内部的 storeId，002–005 都用它）、tenantId、platform、platformStoreId、name、
  status（`ACTIVE` / `UNBOUND` / `TRANSFERRED_OUT` / `PENDING_DELETE`）、syncEnabled、deleteAfter?。
  - 部分唯一索引：`status = 'ACTIVE'` 时 (platform, platformStoreId) 唯一（FR-012）
  - **转移时，原记录改为 TRANSFERRED_OUT，并为新租户新建一条 Store 记录（新的 storeId）**。原租户的所有历史数据都挂在旧的 storeId 上，
    新租户从新的 storeId 开始回填。天然满足「历史数据留在原租户、新租户看不到」（FR-014、SC-004），002–005 都不需要额外处理。
  - 冷却期：查 StoreTransferAudit 中同一个 (platform, platformStoreId) 最近一次转移是否在 7 天之内
  - 所有写操作都在一个事务中完成，并且在事务中写 outbox 事件 `store.transferred`（004 R8 的共享 outbox）
- **Rationale**: 如果在同一条 Store 记录上改 tenantId，就必须同时迁移或隔离 002–005 的全部历史数据，风险很大；新建一条记录最简单。

## R10. 待删除与永久删除

- **Decision**:
  - 删除店铺数据：status 改为 PENDING_DELETE，deleteAfter = 当前时间 + 30 天，syncEnabled 设为 false；
    SessionResolver 和 StoreBindingLookup 都不再返回这家店，所以数据立刻看不到，同步也立刻停止
  - 30 天内可以撤销，恢复为 UNBOUND（数据可以查看，但不同步；想继续同步需要重新绑定）
  - 每天运行 `tenant.purge-due` 任务：对到期的店铺发出 `store.purge {tenantId, storeId}`，
    003、004、005 各自订阅这个事件，删除自己的数据（003 还要删除 `tenants/{t}/stores/{s}/` 下的原始文件）；
    全部模块都确认完成后，把 Store 记为已清除
  - 注销租户：所有店铺都按上面的流程处理，再删除租户级的数据（成本表、共用成本、成员、设备令牌），审计日志保留
- **跨功能影响**：003 R10 和 T059 改为「收到 store.purge 事件时删除原始文件」，不再在解绑时立即删除；
  003、004、005 各新增一个 purge 处理任务。
- **Rationale**: FR-017；各模块只删除自己的数据，001 不需要知道其他模块有哪些表（宪章原则 V 的精神）。

## R11. 套餐、配额与可查看天数

- **Decision**:
  - `Plan`：由代码中的种子数据定义，包括内测、免费、付费 1、2、3 档，额度写在 JSON 中，没有值的额度表示不限
    - 2026-09-28（008）：`Plan` 表成为额度的唯一来源，运营方可在后台修改；代码中的值（`DEFAULT_PLANS`）只作首次初始化的默认值，`ensurePlans` 不再覆盖已有行
  - `TenantPlan`：租户、套餐、生效时间、设置人
  - `UsageCounter`：租户、指标、周期，用 Postgres 的 `UPDATE ... SET count = count + 1 ... WHERE count < limit RETURNING` 原子地扣减
  - 每小时的上传频率限制放在 Redis（003 R11 的「每小时 60 次」）
  - `QuotaChecker` 的正式实现：
    - `checkUpload`：店铺 ACTIVE 且 syncEnabled，并且没有超过每小时的频率
    - `checkRebuild`：本月全量重建次数没有用完
    - `peekAiDiagnosis`（只检查不扣减）+ `consumeAiDiagnosis`（原子扣减）：供 007 使用，007 在体检成功生成报告后才扣减（007 research R6）
    - `checkAutoDiagnosis`：校验每周自动体检额度 `autoDiagnosisPerWeek`，供 007 使用
    - `checkBind`：店铺数没有超过上限
  - `visibleFrom(scope)`：返回当前套餐允许查看的最早日期（FR-023），**005 的查询服务和 006 看板必须用它限制查询范围**
  - 降级（FR-024）：店铺数超出上限时，把最早绑定的店铺以外的店铺设为 syncEnabled = false，并通知所有者去选择保留哪几家
- **跨功能影响**：005 T041（profit-query.service）的所有查询都加上 `from = max(from, visibleFrom)`；新增到 005 的收尾任务中。

## R12. 运营方后台

- **Decision**:
  - OperatorAccount 与 User 完全分开：用户名 + 密码（argon2id）+ TOTP 二次验证（FR-026）
  - 使用独立的 Cookie `op_sid` 和独立的 Session 表，后台路由都在 `/admin/**` 下，页面在 `web/app/(admin)`
  - Next.js 的 `middleware.ts` 跑在边缘运行时，不能访问数据库，所以只做粗筛：按路由检查带的是哪种 Cookie、拒绝混用、校验请求来源。
    **真正的会话解析和校验在各个 Route Handler 中调用 SessionResolver 或 OperatorAuth 完成**
  - 租户的业务接口只接受用户会话；运营方会话访问这些接口一律返回 401。这样从机制上保证运营方看不到经营数据（FR-027）
  - `AdminAuth` 的正式实现就是运营方会话，替换 003 T057 中的 ADMIN_TOKEN 替身
  - 003 的重新解析接口改为要求运营方会话
- **Rationale**: 两套身份在机制上隔离，比在同一套账号里靠角色判断更不容易出错。

## R13. 审计日志（统一）

- **Decision**: 001 新建通用的 `AuditLog` 表，只追加：
  `id, tenantId?, actorType: USER | OPERATOR | SYSTEM, actorId, action, targetType, targetId, before?, after?, reason?, at`。
  绑定、转移、解绑、删除、成员变更、套餐变更、运营操作都写这张表。
  003 的 `AdminAuditLog` 在 001 实现时迁移过来：写一个迁移脚本，并把 003 reparse.service 改为写 AuditLog。
- **Rationale**: SC-005 要求所有这类操作都能在一个地方查到。

## R14. 卖家个人信息的保护

- **Decision**:
  - 手机号用 AES-256-GCM 加密存储，密钥放在环境变量中；查找时用 HMAC-SHA256 的 `phoneHash`
  - 日志和运营后台中的手机号一律显示为 `138****1234` 的形式
  - 同意记录保存协议版本、时间和 IP（FR-002）
- **Rationale**: 卖家的手机号也是个人信息，需要落实个人信息保护法的要求；运营方查租户列表时也不需要看到完整手机号。

## R15. 通知

- **Decision**: `Notification` 表（tenantId, userId?, type, payload, readAt?）。店铺被转出、配额即将用完、降级导致同步暂停时各写一条，
  同时通过 outbox 发出 `notify.requested` 事件，由 007 订阅后推送企业微信；007 实现前只有站内信。
- **Rationale**: FR-014 和 US4-3 要求通知原租户；推送渠道归 007。
