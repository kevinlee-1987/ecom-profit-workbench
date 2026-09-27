# Quickstart: 验证成本表与卖家费用配置

接口见 [contracts/http-api.md](./contracts/http-api.md)，模板格式见 [contracts/template-format.md](./contracts/template-format.md)。

## 前置条件

- 已完成 005 Phase 1/2A，以及 003 Phase 1–2（web 骨架、incoming、readers、parseMoney、assertNoStubsInProduction）
- 本地 Postgres 和 Redis（与 003/005 共用同一个 docker compose）

## 1. 单元测试（不需要数据库）

```bash
pnpm --filter server test costs
```

覆盖：
- 行解析：成本、日期（YYYY-MM-DD / YYYY/M/D / Excel 序列号）、「元/件」、0 元警告、负数报错
- 键和范围的推导（US1-4、US1-5、US5-3）
- FR-009 的日期规则，以及「成本相同视为未变」
- 同一文件中同键、同范围、同日期重复
- 预览动作判定（新增 / 变更 / 未变 / 出错）

## 2. 集成流程

```bash
pnpm --filter server test:integration costs
```

覆盖以下场景：
1. 灌入订单数据，生成 SkuCatalog → 下载模板：两页，预填商品名、规格、编码和当前成本（US1-1）
2. 上传填好的模板 → 30 秒内 PREVIEW_READY（1 万行，SC-002）；预览期间 CostRecord 没有变化（US1-2）
3. 确认 → COMMITTED；发出 1 条 `cost.changed`，effectiveFrom 为最早的受影响日期（US1-3）
4. 把同一个模板原样再上传 → 全部 UNCHANGED，没有新增记录
5. 先预览，接着另一个成员在线修改其中一个 SKU，然后再确认 → STALE，没有写入任何数据（research R2）
6. 调价、修正、删除：影响范围符合 US2 的定义，事件中的 effectiveFrom 正确，CostChangeLog 中有前后值（SC-004）
7. 用过期的 expectedVersion 修改 → 409（FR-014）
8. 共用成本与店铺覆盖：店铺 1 和 3 按 30 元，店铺 2 按 28 元（US5，结合 005 的 matchCost 验证）
9. 商品级成本：3 个没有自己成本的 SKU 都匹配到它；给其中 1 个 SKU 单独设置成本后，这个 SKU 改用自己的（US1-6）
10. 费用配置：设置店铺默认值和商品覆盖（商品覆盖只填了面单）→ 各字段正确回退到店铺默认值；发出 `config.changed`，只改可回收比例时 `fields = ['returnRecovery']`（US4）
11. **跨租户负向用例**：租户 B 读写租户 A 的成本、批次、费用配置都返回 404；共用成本不会被其他租户匹配到
12. 没有管理权限的成员调用写接口返回 403（FR-020，使用权限替身的「拒绝」模式）

## 3. 与 005 联调

导入成本后，005 在 5 分钟内重算，缺成本清单变短，成本覆盖率上升（SC-003、US3）。
