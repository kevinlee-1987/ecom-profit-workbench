# Contract: 角色与权限矩阵

位置：`server/src/shared/permissions.ts`。`PermissionChecker.can(scope, userId, action)` 按下表判断，只有 ✓ 的组合放行。

| action | OWNER | ADMIN | VIEWER | 使用方 |
|---|---|---|---|---|
| `dashboard.read`（看板、利润、状态） | ✓ | ✓ | ✓ | 005、006 |
| `cost.write`（成本导入、调价、修正、删除） | ✓ | ✓ | | 004（原来的 `canManageCosts`） |
| `sellerFee.write` | ✓ | ✓ | | 004 |
| `feeRule.write`（平台费率覆盖） | ✓ | ✓ | | 005 |
| `rebuild.request` | ✓ | ✓ | | 005 |
| `store.bind` / `store.transfer` / `store.unbind` | ✓ | ✓ | | 001、002 |
| `store.syncSelection` | ✓ | | | 001 |
| `ingest.upload`（插件上传） | ✓ | ✓ | | 003 |
| `member.invite` / `member.remove` | ✓ | ✓（不能移除 OWNER 和 ADMIN） | | 001 |
| `member.roleChange` / `owner.transfer` | ✓ | | | 001 |
| `tenant.rename` | ✓ | ✓ | | 001 |
| `tenant.delete` | ✓ | | | 001 |
| `device.revokeOthers` | ✓ | ✓ | | 001 |
| `aiDiagnosis.run` | ✓ | ✓ | ✓ | 007（仍然受配额限制） |
| `aiDiagnosis.read`（查看体检历史和报告） | ✓ | ✓ | ✓ | 007 |
| `push.configure`（设置、修改、删除企业微信 Webhook，发送测试消息） | ✓ | ✓ | | 007 |
| `push.read`（查看是否已配置、脱敏地址、开关和最近结果） | ✓ | ✓ | ✓ | 007 |

- 只读成员（VIEWER）连接的插件**不能上传**。插件拿到的是只读用户的令牌时，同步会返回 403；插件提示「请让管理员连接插件」。
- 新增 action 时，必须同时修改这张表、`permissions.ts` 和对应的测试。
