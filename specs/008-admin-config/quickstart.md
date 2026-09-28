# Quickstart: 运营后台：模型与套餐配置

## 前置条件

- 测试容器已启动（`server/docker-compose.test.yml`：PG 55532、Redis 56479）
- 已创建运营方账号（`docs/deploy.md`「运营方账号」一节）并能登录 `/admin`
- 开发环境可以不设 `PLATFORM_SECRET_KEY`（使用固定开发密钥）；生产环境必须设置

## 自动化验证

```bash
pnpm --filter @pdd-profit/server exec vitest run --project unit tests/unit/admin-config
pnpm --filter @pdd-profit/server exec vitest run --project integration tests/integration/admin-config
pnpm --filter @pdd-profit/web test          # 含运营后台新接口的隔离扫描
```

覆盖：地址校验与内网 IP 拦截（R4）；密钥加密、脱敏与泄露扫描（SC-003）；来源切换 ENV → DB；并发冲突；没有启用模型时的确认；
体检使用新配置与停用后切换；改额度后配额判定、可查看天数、体检统计期上限立即变化（SC-002）；`ensurePlans` 不覆盖（SC-005）；调低店铺上限触发暂停与通知；审计记录（SC-006）；负向清单（SC-004）。

## 人工验证

1. **来源切换**：全新环境打开「模型配置」→ 显示「当前使用部署配置」及环境变量中的模型名（不显示密钥）。
2. **新增与测试**：新增一个模型（真实 DeepSeek 或通义千问密钥）→ 测试连接显示成功和耗时 → 保存；列表只显示密钥首尾 4 位。
3. **即时生效**（SC-001 计时）：把新模型调到第一位 → 在卖家端发起一次体检 → 体检历史显示报告由该模型生成；全程不重启服务。
4. **切换与兜底**：停用第一个模型 → 体检改用下一个；停用全部 → 保存时弹出「体检将全部改用模板报告」确认 → 确认后体检显示模板报告、不扣次数。
5. **地址校验**：分别填 `http://…`、`https://10.0.0.1/v1`、`https://localhost/v1`、`https://api.example.com:8443/v1` → 均拒绝。
6. **套餐额度**：把免费版每月体检次数改为 5 → 用已用 3 次的免费版租户再体检成功；把可查看天数改为 14 → 该租户看板可选近 14 天。
7. **调低上限**：把付费 5 店的上限改为 3 → 保存前提示受影响的租户数 → 保存后这些租户超出的店铺暂停同步、所有者收到通知。
8. **重启不回退**：重启 worker → 额度仍为修改后的值。
9. **审计**：运营后台「审计日志」按 `platform.llm.update`、`platform.plan.update` 筛选，看到操作人、原因和前后值；换密钥的记录只写「已更换」。
