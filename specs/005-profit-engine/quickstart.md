# Quickstart: 验证利润引擎

用于验证功能是否完成，不包含实现细节。数据结构见 [data-model.md](./data-model.md)，
接口见 [contracts/](./contracts/)。

## 前置条件

- Node.js 22、pnpm、Docker（用于本地 Postgres 和 Redis）
- 在仓库根目录执行过 `pnpm install`
- （可选）`m0-validation/samples/<seller>/` 下放好脱敏样本和 `expected.json`（卖家认可的 Excel 结果），不进 git

## 1. 核心单元测试（不需要数据库）

```bash
pnpm --filter server test profit/core
```

预期：spec 中 US1–US5 的每个验收场景都有同名测试用例并通过，包括：
- 成本按生效日期取值（US1-2）
- 保本 ROI = 4.00，计划标为亏钱且估算亏损为 250.00（US2-1、US2-2）
- 四种退款类型的冲回结果（US4）
- contracts/core.md 中的 6 条不变量

## 2. M0 金样本对比（SC-001 / SC-002）

```bash
pnpm --filter server test:golden
```

预期：
- 每位卖家输出一行：`店铺月合计差异 ≤ 1%`、`逐单差异 ≤ 0.01 元的订单占比 ≥ 99%`、`平台结算净额一致率 100%`
- 样本目录不存在时，打印 `SKIPPED: no M0 samples`，退出码为 0

## 3. 集成流程（需要数据库和队列）

```bash
docker compose -f server/docker-compose.test.yml up -d
pnpm --filter server prisma migrate dev
pnpm --filter server test:integration profit
```

覆盖以下场景：
1. 灌入合成的订单、推广、账单 → 触发 `ingest.completed` → 60 秒内 ProfitDaily 和 PlanProfitability 都有结果（测试环境；生产目标是 5 分钟，SC-003），日志中有 `profit.freshness_ms`
2. 修改一条成本 → 只有生效期内的订单 `calcVersion` 加 1（US5-1、FR-020）
3. 对 3 万笔合成订单执行 `full-rebuild` → 10 分钟内完成；重建期间读接口返回旧结果且 `rebuilding: true`（SC-004、US5-2）
4. **跨租户负向用例**（服务层与任务层）：租户 B 的 scope 查询租户 A 的 storeId 得到空结果或 NOT_FOUND；伪造 payload 中 tenantId 的任务执行失败，不会写入任何数据。
   HTTP 层「读接口返回 404」的负向测试由 006 在实现 Route Handler 时负责
5. 同一份报表灌入两次 → 利润合计不变（FR-022）

## 4. 手工验收（M2 看板上线后）

用 M0 卖家的真实店铺检查：成本覆盖率提示是否出现，亏钱推广计划清单是否得到卖家认可（SC-005、SC-006）。
