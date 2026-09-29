# Contract: 001 的 HTTP 接口

实现位置：`web/app/api/auth/**`、`web/app/api/tenants/**`、`web/app/api/stores/**`、`web/app/api/devices/**`、
`web/app/api/me/**`、`web/app/api/admin/**`。错误统一返回 `{error:{code,message}}`。
带「角色」一列的接口，按 contracts/permissions.md 的矩阵校验权限。

## 登录与会话

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/otp/send` | `{phone, captchaTicket?}` → 204。发送太频繁返回 429 `OTP_COOLDOWN` 或 `OTP_HOURLY_LIMIT`；需要人机验证时返回 428 `CAPTCHA_REQUIRED`（FR-001） |
| POST | `/api/auth/otp/verify` | `{phone, code, acceptTerms?: {termsVersion, privacyVersion}}` → 设置 `sid` Cookie，返回 `{user, tenants, activeTenantId, isNew}`。验证码错误返回 401 `OTP_INVALID`，并带剩余次数；**先校验验证码**，验证码正确后才按账号状态返回：新用户没有 acceptTerms 时 400 `TERMS_REQUIRED`（验证码不作废，勾选后可用同一个验证码重试），账号停用 401 `USER_DISABLED`。验证码不对时，已注册、未注册、已停用的手机号结果完全相同（防账号枚举） |
| GET | `/api/auth/wechat/start` | 302 跳转到微信授权页（带 state）；`AUTH_WECHAT_ENABLED = false` 时返回 404 |
| GET | `/api/auth/wechat/callback` | 已绑定手机号 → 登录并跳转首页；没有绑定 → 跳转到 `/login/bind-phone`（暂存 unionid，10 分钟内有效） |
| POST | `/api/auth/wechat/bind-phone` | `{phone, code, acceptTerms?}` → 登录；这个手机号已经注册过时，把微信绑到已有账号（US2-1）。与 otp/verify 一样先校验验证码，之后才返回 `TERMS_REQUIRED`、`USER_DISABLED`、409 `PHONE_HAS_WECHAT` |
| GET | `/login/link?t=` | 一次性登录链接（FR-004）：先显示协议页，用户勾选同意后调用 `POST /api/auth/link/consume {t, acceptTerms}` 建立会话；已使用或已过期时显示「链接已失效，请联系客服」；`AUTH_ONE_TIME_LINK_ENABLED = false` 时返回 404 |
| POST | `/api/auth/logout` | 删除当前会话 |
| POST | `/api/auth/logout-all` | 删除当前用户的全部会话 |
| POST | `/api/auth/switch-tenant` | `{tenantId}`，必须是本人所属的租户，否则 404 |
| POST | `/api/tenants` | `{name}` → 新建租户，本人成为 OWNER，并切换过去；本人已经拥有 5 个租户时返回 409 `TENANT_LIMIT`（FR-029） |

## 账号（/api/me）

`GET /api/me`、`PATCH /api/me {nickname}`、`POST /api/me/phone/change {oldCode, newPhone, newCode}`（验证新旧两个手机号，成功后删除全部会话）、
`POST /api/me/wechat/unbind`、`POST /api/me/delete`（本人是某个租户的所有者时返回 409 `OWNS_TENANT`）、
`GET /api/me/notifications`、`POST /api/me/notifications/:id/read`

## 租户与成员

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| PATCH | `/api/tenants/current` | OWNER/ADMIN | 修改租户名称 |
| GET | `/api/tenants/current/members` | 所有角色 | 成员列表，手机号脱敏显示 |
| POST | `/api/tenants/current/invitations` | OWNER/ADMIN | `{phone, role: ADMIN \| VIEWER}`；ADMIN 不能邀请 OWNER |
| DELETE | `/api/tenants/current/invitations/:id` | OWNER/ADMIN | |
| PATCH | `/api/tenants/current/members/:userId` | OWNER | `{role}`；不能修改 OWNER 自己的角色（FR-030） |
| DELETE | `/api/tenants/current/members/:userId` | OWNER/ADMIN | ADMIN 不能移除 OWNER 和其他 ADMIN；移除后，该成员在本租户的会话和设备令牌立即失效 |
| POST | `/api/tenants/current/ownership-transfer` | OWNER | `{toUserId}`（对方必须是 ADMIN）；对方通过 `POST .../accept` 接受 |
| POST | `/api/tenants/current/delete` | OWNER | 标记为待删除（FR-017） |
| POST | `/api/tenants/current/delete/cancel` | OWNER | 30 天内撤销 |
| GET | `/api/tenants/current/plan` | 所有角色 | `{plan, limits, usage, visibleFrom}` |

## 店铺（002 contracts/server-api.md 中标为 001 的部分）

| 方法 | 路径 | 角色 | 说明 |
|---|---|---|---|
| GET | `/api/stores` | 所有角色 | 当前租户的 ACTIVE、UNBOUND、PENDING_DELETE 店铺（带 syncEnabled）；插件可以用设备令牌调用。（009）每项新增 `shopType`（`TAOBAO` \| `TMALL` \| null）和 `platformLabel`（「拼多多」「淘宝」「天猫」） |
| POST | `/api/stores/bind` | OWNER/ADMIN | `{platform, shopType?, platformStoreId, storeName}`；只接受插件的设备令牌（网页会话 → 403 `DEVICE_REQUIRED`）；行为同 002 contracts：200 / 409 `BOUND_TO_OTHER_TENANT` / 409 `TRANSFER_COOLDOWN` / 409 `SHOP_TYPE_CHANGED`（009）/ 403 `PLAN_LIMIT` / 429 |
| POST | `/api/stores/transfer` | OWNER/ADMIN | `{platform, shopType?, platformStoreId, confirm: true}`；只接受插件的设备令牌（网页会话 → 403 `DEVICE_REQUIRED`） |
| POST | `/api/stores/:storeId/unbind` | OWNER/ADMIN | `{deleteData: boolean}` |
| POST | `/api/stores/:storeId/delete/cancel` | OWNER/ADMIN | 30 天内撤销删除 |
| POST | `/api/stores/sync-selection` | OWNER | `{storeIds}`：降级后选择保留同步的店铺（FR-024），数量不能超过上限 |

插件（设备令牌）调用 bind 或 transfer 时，按令牌所属用户的角色判断：VIEWER 返回 403 `FORBIDDEN_ROLE`，插件提示「请让管理员绑定」。

（009）bind 和 transfer 的平台与店铺类型：
- `platform` 取值来自服务端平台注册表（`PDD`、`TAOBAO`），不认识的平台返回 400 `VALIDATION`。
- `shopType`：淘宝平台必填（`TAOBAO` 或 `TMALL`），拼多多不能带；不符合时返回 400 `VALIDATION`。
- 这家店已在当前租户下有效绑定、但店铺类型不同时，bind 和 transfer 都返回 409 `SHOP_TYPE_CHANGED`（「店铺类型已变化，请先在网页上解绑原来的店，再重新绑定」）；解绑后重新绑定会生成新的店。
- 从其他租户转移过来时（transfer），新店铺记录用这次插件识别到的 `shopType`，原租户的历史数据留在原记录上；运营方批准的转移沿用原记录的 `shopType`。
- 审计 `store.bind` 的 after 带 `shopType`；`store.transfer` 的审计和 `store.transferred` 事件带新记录的 `shopType`。

## 设备令牌

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/extension/connect?ext=<extensionId>`（页面） | extensionId 不在白名单中时拒绝；需要已登录；属于多个租户时先选择租户（US5-4） |
| POST | `/api/devices/issue` | `{extensionId, tenantId, deviceLabel}`，由 connect 页面调用 → `{token}`（只返回这一次） |
| GET | `/api/devices` | 当前用户在当前租户下的设备 |
| DELETE | `/api/devices/:id` | 撤销；OWNER/ADMIN 也可以撤销其他成员的设备 |

## 运营方后台（/api/admin/**，只接受运营方会话，research R12）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/admin/auth/login` | `{username, password}` → 返回需要 TOTP 的状态 |
| POST | `/api/admin/auth/totp` | `{code}` → 设置 `op_sid` Cookie |
| GET | `/api/admin/tenants?q=&page=` | 租户列表：名称、所有者的脱敏手机号、套餐、店铺数、创建时间；**不包含任何经营数据** |
| PUT | `/api/admin/tenants/:tenantId/plan` | `{planCode, effectiveFrom, reason}` → 写 AuditLog |
| POST | `/api/admin/login-links` | `{phone, tenantName?, consentConfirmed: true}` → `{url}`；只在 `AUTH_ONE_TIME_LINK_ENABLED = true` 时可用；只发给还没有账号的手机号（已注册 → 409 `USER_EXISTS`，使用时已注册同样 409） |
| POST | `/api/admin/store-transfers` | `{platform, platformStoreId, toTenantId, reason}`：冷却期内的转移由运营方批准。（009）`platform` 按平台注册表校验；新记录沿用原记录的 `shopType` |
| GET | `/api/admin/store-transfers` | （009）转移店铺时可选的平台（来自平台注册表）：`{platforms: [{value, label}]}`，淘宝平台的 label 为「淘宝 / 天猫」 |
| GET | `/api/admin/audit-logs?tenantId=&action=&from=&to=` | |
| POST | `/api/admin/users/:userId/disable` 和 `/enable` | `{reason}`；停用后立即删除该用户的全部会话、撤销全部设备令牌，并写 AuditLog `user.disable` / `user.enable`（FR-027） |
| POST | `/api/admin/ingest/reparse` | 003 已定义的接口，鉴权改为运营方会话 |

**机制约束**：`/api/admin/**` 以外的业务接口一律不接受 `op_sid`（FR-027）。
