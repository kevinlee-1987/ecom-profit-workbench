# auth — 身份与登录（001）

账号、会话、插件设备令牌、运营方后台。规格见 `specs/001-tenant-auth/`。
手机号是账号的唯一身份：数据库只存 AES-256-GCM 密文、HMAC 哈希（用于查找）和脱敏值（`138****1234`，用于展示和日志），**任何日志、审计、告警都不出现明文手机号**。

## 三种身份

| 身份 | 凭证 | 解析 | 能访问 |
|---|---|---|---|
| 网页会话 | Cookie `sid`（httpOnly、SameSite=Lax） | `session-resolver.ts`：每次请求查 Session、User、Membership、Tenant，不缓存 | 业务接口（`withUser`）、账号接口（`withSession`） |
| 插件设备令牌 | `Authorization: Bearer <令牌>` | `device-token.ts`：撤销、过期、成员关系不存在都返回 401 | 业务接口（按令牌绑定的租户） |
| 运营方会话 | Cookie `op_sid`，必须通过 TOTP 二次验证 | `operator-auth.ts` | 只有 `/api/admin/**`；业务接口一律拒绝运营方会话（FR-027） |

- 会话 7 天不活动过期，最多每 10 分钟更新一次 lastSeenAt；更换手机号、停用账号、注销账号时删除该用户的全部会话。
- 被移出租户：下一次请求返回 401 `TENANT_ACCESS_REVOKED` 并清空会话里的当前租户；租户待删除：业务接口返回 403 `TENANT_PENDING_DELETE`。
- 网页会话发起的写请求校验 Origin / Referer（`assertSameOrigin`）；插件用 Bearer 令牌，不带 Cookie，不受 CSRF 影响。
- `request-auth.ts` 的开发替身（`Bearer dev:<tenantId>:<userId>`、Cookie `dev_session`）只在非生产环境且 `DEV_AUTH=1` 时生效，打开即登记为替身。

所有 Route Handler 都必须经过 `web/lib/route-context.ts` 的 `withUser` / `withSession` / `withPublic` / `withOperator` 之一；
`web/tests/api/write-endpoints-guarded.test.ts` 枚举全部路由检查这一点，并用只读成员调用每个业务写接口断言 403。

## 登录方式

| 文件 | 内容 |
|---|---|
| `otp.ts` | 验证码：5 分钟有效，错 5 次作废；同一手机号 60 秒冷却、每小时 5 次；同一 IP 每天 20 次，超过后要求人机验证（428） |
| `signup.ts` | 验证码登录；新用户必须同意当前版本的协议；先接受待处理的邀请，没有邀请才新建租户。`completeLogin` 供三种登录方式共用 |
| `wechat.ts` | 微信开放平台扫码（`AUTH_WECHAT_ENABLED`）：state 同时存 Redis 和 Cookie；没绑定的微信先用验证码绑定手机号 |
| `one-time-link.ts` | 内测用的一次性登录链接（`AUTH_ONE_TIME_LINK_ENABLED`）：运营方发放，24 小时内有效、只能用一次，用户本人勾选协议后才登录 |
| `account.ts` | 昵称、更换手机号（新旧号码都验证）、注销账号（所有者先转让或注销租户）、站内通知 |
| `sms/`、`captcha/` | 短信和人机验证：开发用 console / allow，生产用腾讯云 |

## 运营方后台

- `operator-auth.ts`：用户名 + 密码（argon2id）+ TOTP；登录每 10 分钟最多 5 次；同一个动态码不能重复使用。
- `admin.service.ts`：租户列表（只有名称、所有者脱敏手机号、套餐、店铺数，没有经营数据）、审计日志查询、停用 / 启用用户。
- 账号用 `server/scripts/create-operator.ts` 创建（见 `docs/deploy.md`），没有注册入口。

## 审计

写操作在同一个事务里调用 `shared/audit.ts` 的 `writeAudit`；before / after 中出现手机号格式的字符串直接抛错。
action 清单以 `specs/001-tenant-auth/data-model.md` §6 为准，`tests/integration/auth/audit-coverage.test.ts` 从文档读取清单逐个验证，新增 action 时要同时补上对应操作。
