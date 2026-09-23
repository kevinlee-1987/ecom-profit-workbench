# Implementation Plan: 成本表与卖家费用配置

**Branch**: `004-cost-table` | **Date**: 2026-09-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/004-cost-table/spec.md`

## Summary

卖家通过 Excel 模板批量导入成本：模板预填卖过的 SKU 和商品，上传后先在队列中解析出预览，确认后在一个事务中写入。
也可以在线调价、修正或删除，每次都留下变更历史，并用乐观锁防止多人同时修改。
成本按「商家编码 / SKU ID / 商品 ID + 适用范围 + 生效日期」保存，匹配逻辑只在 005 的 `matchCost` 中实现一份。
卖家费用配置（面单、包材、可回收比例）的维护从 005 移到 004。所有变更都通过共享 outbox 发出 `cost.changed` / `config.changed`，由 005 负责重算。

## Technical Context

**Language/Version**: TypeScript（严格模式），Node.js 22 LTS

**Primary Dependencies**: Next.js Route Handler 和页面（web）、BullMQ、Prisma、zod、decimal.js、xlsx 读写库（生成模板需要支持下拉框数据验证，具体库在 M1 开工时核对）；复用 003 的 readers 和 parseMoney

**Storage**: PostgreSQL（CostRecord、CostChangeLog、CostImportBatch/Row、SellerFeeConfig、SkuCatalog、OutboxEvent）；上传文件只在 incoming 临时目录中短暂存放，不进对象存储

**Testing**: Vitest（单元测试和集成测试）

**Target Platform**: 与 003 相同（香港 VPS，web 和 worker 同机部署）

**Project Type**: Web 服务 + 页面（在 web 中新增成本管理页和费用配置页）

**Performance Goals**: 1 万行模板 30 秒内出预览，确认后 1 分钟内写完（SC-002）

**Constraints**: 预览阶段不写任何成本数据；提交是原子的；不保存上传文件原件；金额用 Decimal

**Scale/Scope**: 每个租户 200 到 1 万个 SKU，1–20 家店铺

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 成本由卖家自己填写；上传文件不保存原件，只保存识别出的字段，未知列一律丢弃（R1）；不涉及平台后台的写操作 | ✅ |
| II 多租户隔离 | 所有表都有 tenantId；共用成本只在本租户内共享；SKU ID 和商品 ID 键必须指定店铺，且店铺必须属于该租户；有跨租户负向测试；成本导入触发的增量重算不单独计配额（R12，与 005 R12 一致），另设导入限流 | ✅ |
| III 精度与口径可追溯 | Decimal；每条成本都有生效日期；调价、修正、删除的影响范围有明确定义；CostChangeLog 记录完整的前后快照；匹配规则只有 005 一份 | ✅ |
| IV 解析防改版 | 模板列名是固定契约，缺必需列时整份拒绝并指明缺哪一列；行级错误逐行列出、带错误码；不静默填默认值（未填日期的规则在预览中逐行展示） | ✅ |
| V 适配器 | 键类型是通用的，没有平台分支 | ✅ |
| VI 阶段门控 / 范围 | 不做 ERP（不自动获取进货价）；只产出设计文档，实现要等 M0 通过 | ✅ |

**Post-Design 复核**：设计中发现并修正了三处：
1. 模板预填了当前成本，卖家原样重新上传时会凭空新增一批「今天调价」的记录，已规定这类行视为未变（R3）。
2. 导入时生效日期与已有记录相同，实际效果等于修正，已在模板说明和预览中明确标出。
3. 卖家费用配置原先 005 和 004 各有一套接口，已统一归 004（R9）。

复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/004-cost-table/
├── plan.md
├── research.md          # R1–R12
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── http-api.md
│   ├── template-format.md
│   └── events.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
server/
├── prisma/schema.prisma            # 新增 CostRecord, CostChangeLog, CostImportBatch, CostImportRow,
│                                   #   SellerFeeConfig, SkuCatalog, OutboxEvent
├── src/
│   ├── shared/
│   │   ├── outbox.ts               # 在事务中写入事件 + 发布循环（共享）
│   │   └── permission.ts           # PermissionChecker 接口 + 替身
│   └── costs/
│       ├── core/                   # 行解析、键和范围推导、日期规则、预览判定、模板列定义（纯函数）
│       ├── repo/                   # cost-record, change-log, import, seller-fee, sku-catalog
│       ├── services/               # template, import, cost-record, seller-fee, missing（调用 005）
│       └── jobs/                   # preview, commit, catalog-refresh, expire-imports
└── tests/{unit,integration}/costs/, tests/fixtures/costs/
web/
├── app/api/costs/**                # 见 contracts/http-api.md
├── app/api/seller-fee/**
└── app/(app)/costs/                # 成本列表、导入预览、单个 SKU 的历史、缺成本清单
    app/(app)/settings/seller-fee/  # 费用配置页
    components/SellerFeeBanner.tsx  # FR-017 的未设置提示，006 的利润页引用
```

**Structure Decision**: 沿用 pnpm workspace。004 第一次在 web 中加入页面，
页面框架（`app/(app)/layout.tsx`，登录后的外壳）如果 001 还没提供，就先由 004 建一个最简版本，001 实现时再替换。

**跨功能影响**（本次一并同步）：
- **003**：Order 增加 `productName?`、`skuSpec?`，并建三个索引（data-model「对其他功能的要求」）；T031、T033 相应调整。
- **005 contracts/jobs.md**：`cost.changed.keys` 改为 `{keyType, keyValue, storeId?}`；`config.changed` 增加可选的 `fields`。
- **005 data-model B2**：标注「由 004 维护」，商品覆盖行的字段可以为空，取值时逐字段回退到店铺默认值。
- **005 tasks**：T035 不再创建 SellerFeeConfig；T042 删除 seller-fee 接口；T071 按新的 keys 格式查找受影响的订单。
- **005 contracts/profit-api.md**：删除 seller-fee 接口。

## Complexity Tracking

> 宪章检查没有违规项，本节不需要填写。
