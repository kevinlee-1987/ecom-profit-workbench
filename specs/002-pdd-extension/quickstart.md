# Quickstart: 验证拼多多浏览器插件

适配器接口见 [contracts/platform-adapter.md](./contracts/platform-adapter.md)，服务端接口见 [contracts/server-api.md](./contracts/server-api.md)。

## 前置条件

- 已完成 003 Phase 1–2 和 US1（上传接口能用），以及 `packages/pdd-rules`
- Node 22、pnpm、Chrome ≥ 116；本地起 003 测试服务端（docker compose）
- （可选）`m0-validation/samples/pdd-responses/` 下有 M0 录制并脱敏的拼多多接口响应（不进 git）

## 1. 单元测试

```bash
pnpm --filter pdd-rules test
pnpm --filter extension test
```

预期：
- pdd-rules 的 4 条约束都有测试并通过
- 同步引擎状态机：每个状态迁移都有测试；Service Worker 在任意一步被回收，重启后都能从保存的状态继续
- 脱敏：合成的订单报表（含收货人、手机号、地址列）经过脱敏后，这三列不见了，多了「省份」列，其余列和说明行不变；自检通过
- 自检兜底：故意让 STRIP 规则漏掉一列，自检能拦下来，状态为 PAUSED_FORMAT
- 调度：闹钟错过 3 次只执行 1 次；同一店铺不会同时跑两轮；限流时重试间隔按 1、2、4…分钟增长

## 2. 端到端（模拟的拼多多后台）

```bash
pnpm --filter extension test:e2e      # Playwright 加载插件，同时启动 mock-pdd 和 003 测试服务端
```

覆盖以下场景：
1. 登录插件，通过 connect 页面拿到令牌 → 识别店铺 → 绑定成功（US1-1）；店铺已被其他租户绑定 → 确认转移（US1-4）
2. 立即同步 → 四类报表都得到 SUCCEEDED 批次；服务端收到的文件中没有任何个人信息列（US2-1、US2-2、SC-003）
3. 模拟后台返回「操作过于频繁」→ 延后重试，其他类别继续（FR-019）
4. 模拟生成超时 → 这一类记为 EXPORT_TIMEOUT，稍后重试（US2-4）
5. 同步中途切换模拟的登录店铺 → ABORTED_STORE_CHANGED，服务端没有收到文件（research R8）
6. 模拟登录过期 → 角标显示「!」，不发起导出；恢复登录后 5 分钟内补同步（US4）
7. 服务端配置 `disabledKinds = ["PROMO:SCENE"]` → 场景推广不再同步；`minVersion` 高于当前版本 → 停止上传并提示升级（FR-022）
8. 回填 90 天，中途重启浏览器 → 从中断处继续，已完成的日期段不重复上传（US5）
9. 实时推广：每 15 分钟调用一次 promo-realtime，服务端的快照随之更新；读取失败时不影响报表同步（FR-011）
10. 检查 manifest：权限只有 storage、alarms、scripting，host_permissions 只有指定的域名（FR-020）

## 3. 真实店铺验收（M0 / M2，人工）

在测试店铺中，分别用 Chrome、Edge、紫鸟、AdsPower 跑一遍：安装 → 绑定 → 立即同步 → 保持 8 小时自动同步 → 登录过期提醒。
每项都记录耗时和结果（SC-001、SC-004、SC-006）。
