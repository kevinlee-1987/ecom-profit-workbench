# Quickstart: 验证租户、账号与登录

接口见 [contracts/http-api.md](./contracts/http-api.md)，权限见 [contracts/permissions.md](./contracts/permissions.md)，
替身对照见 [contracts/stub-replacements.md](./contracts/stub-replacements.md)。

## 前置条件

- 003 Phase 1–2（web 骨架、`shared/events.ts`）、004 T004（共享 outbox）已完成
- 本地 Postgres 和 Redis；`.env` 中设置 `SMS_SENDER=console`、`CAPTCHA=allow`、`AUTH_WECHAT_ENABLED=false`、`AUTH_ONE_TIME_LINK_ENABLED=true`、`PHONE_ENC_KEY`、`PHONE_HMAC_KEY`、`EXTENSION_ID_ALLOWLIST`

## 1. 单元测试

```bash
pnpm --filter server test auth tenancy shared/permissions
```

覆盖：
- 令牌生成和哈希；会话滑动过期
- 验证码：有效期、错误次数、各项限频
- 权限矩阵：每一格都有测试
- 店铺状态机
- 冷却期计算
- 配额的原子扣减（并发 20 次时不会超额）
- 手机号的加密、哈希和脱敏

## 2. 集成测试

```bash
pnpm --filter server test:integration auth tenancy
```

覆盖以下场景：
1. 新手机号收到验证码（控制台打印）→ 注册 → 自动建租户并成为 OWNER；没有同意协议时返回 TERMS_REQUIRED（US1）
2. 同一个手机号 60 秒内第二次发送返回 429；第 6 次（一小时内）返回 429；输错 5 次后验证码作废（FR-001）
3. 运营方登录（密码 + TOTP）→ 为手机号生成一次性链接 → 用链接登录 → 再用一次时显示已失效（FR-004）
4. 邀请 VIEWER → VIEWER 调用任何写接口都返回 403；移除该成员后，他的下一次请求返回 401，他的设备令牌也失效（US3、SC-003）
5. 设备令牌：签发、使用、撤销后返回 401；把时间推进 31 天后返回 401（US5）
6. 店铺：A 绑定 X（重复绑定幂等）→ B 请求绑定得到 409 → B 确认转移 → 检查以下几点（US4、SC-004）：
   - A 的 Store 变为 TRANSFERRED_OUT，B 拿到新的 storeId
   - A 收到 Notification，AuditLog 中有转移记录
   - 用 B 的会话查询 A 旧 storeId 下的利润、成本、批次，全部返回 404
   - 7 天内 A 再转回，返回 TRANSFER_COOLDOWN；运营方批准后转移成功
7. 解绑并选择删除 → PENDING_DELETE，数据立即看不到 → 撤销 → 恢复为 UNBOUND；再次删除后把时间推进 31 天 → 发出 store.purge → 003、004、005 都确认后设置 purgedAt（FR-017）
8. 套餐：FREE 租户绑定第 2 家店返回 PLAN_LIMIT；查询 8 天前的利润时，结果被截到 visibleFrom；从 PAID_2 降级到 FREE 时，只保留 1 家店继续同步（US6）
9. 运营方会话调用 `/api/profit/*` 或 `/api/costs/*`，返回 401（FR-027、SC-002）
10. **替身全部替换后**，把 002–005 的集成测试和端到端测试全部重跑一遍，结果都通过（SC-006）；在生产配置下启动 worker 和 web，`assertNoStubsInProduction` 没有报错

## 3. 人工验收

资质就绪后，在测试环境中用真实手机号和微信各走一遍注册、登录，计时不超过 1 分钟（SC-001）。
