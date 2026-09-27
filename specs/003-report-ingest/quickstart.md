# Quickstart: 验证报表上传与解析入库

接口见 [contracts/http-api.md](./contracts/http-api.md)，数据结构见 [data-model.md](./data-model.md)。

## 前置条件

- 已完成 005 Phase 1（monorepo、server 包、测试配置）
- Docker：Postgres、Redis，另加 MinIO（本地模拟 S3 兼容存储）
- （可选）`m0-validation/samples/<seller>/reports/` 下放好脱敏报表，以及 `report-totals.json`（每份报表的行数和金额合计，人工从原报表核对得出），不进 git

## 1. 解析引擎单元测试（不需要数据库）

```bash
pnpm --filter server test ingest adapters/pdd
```

预期：contracts/report-spec.md 中的 5 条不变量都有测试并通过，另外包括：
- 表头前有说明行的 CSV、GBK 编码的 CSV、XLSX 三种格式都能解析
- 个人信息检测：收货人列、备注中的手机号、脱敏手机号都被拦截；订单号和 SKU ID 不会误报

## 2. M0 样本逐份核对（SC-002）

```bash
pnpm --filter server test:golden ingest
```

预期：每份样本的入库行数和金额合计与 `report-totals.json` 完全一致；没有样本时打印 `SKIPPED` 并通过。

## 3. 集成流程

```bash
docker compose -f server/docker-compose.test.yml up -d   # 含 minio
pnpm --filter server prisma migrate dev
pnpm --filter server test:integration ingest
```

覆盖以下场景：
1. 上传订单样本 → 返回 202 → 批次在 2 分钟内（测试环境通常是秒级）变为 SUCCEEDED，对象存储中路径为 `tenants/{t}/stores/{s}/raw/ORDER/...`，
   收到 1 条 `ingest.completed`（SC-001、US1-1）
2. 同一文件再次上传 → 返回 200 DUPLICATE；再上传一份导出时间更早的重叠报表 → 数据不变（US1-2、SC-005）
3. 后到的报表中订单变为「退款成功」→ refundType 被填上；再下一份中退款被撤销 → refundType 被清空（US1-3、US1-4）
4. 删掉必需列 → FORMAT_MISMATCH，0 行写入，失败原因中列出缺失列，产生告警；原始文件已保存（US2-1、SC-003）
5. 错误行占 0.5% → PARTIAL；错误行占 2% → FORMAT_MISMATCH（FR-012）
6. 带收货人列的文件、备注中有手机号的文件 → REJECTED_PII；对象存储和 incoming 目录中都没有这两个文件（US5、SC-004）
7. 报表中的店铺标识与绑定店铺不一致 → REJECTED_STORE_MISMATCH
8. **跨租户负向用例**：租户 B 查询租户 A 的批次或状态 → 404；伪造 payload 中 tenantId 的任务 → 失败且没有写入；raw SQL 仓储函数传入其他租户的 scope 时查不到数据
9. 处理过程中注入异常 → 事务回滚，0 行写入，自动重试后成功；如果在提交之后、发出事件之前崩溃，重启后会补发事件
10. 重新解析：修改列名映射并升级 ruleVersion，对 30 天批次重新解析 → 结构化数据与重新上传的结果一致，只发出 1 条 `rebuild.requested`（US6）
11. 性能（`RUN_PERF=1`）：单店 90 天原始文件重新解析 ≤ 15 分钟（SC-006）

## 4. 与 005 联调

005 的 T043 集成测试把本功能真实发出的 `ingest.completed` 作为输入：上传报表后，ProfitDaily 中应该有结果。
