# ingest — 报表入库（003）

插件上传的平台报表 → 个人信息检查 → 保存原始文件 → 按报表规格解析 → 写入结构化表 → 发出 `ingest.completed`。
规格见 `specs/003-report-ingest/`。

## 处理流程（`jobs/process.ts`）

1. 读前 20 行定位表头（`core/header.ts`），找不到时按「无表头」继续做个人信息检查。报表规格按批次的平台、店铺类型、类别、子类查找（009：先带店铺类型、再不带）
2. 个人信息检查（`core/pii.ts`，规则在 `packages/platform-rules`）：命中即拒收，临时文件立即删除，**不保存**
3. 报表中的店铺标识与绑定不一致 → 拒收
4. 通过后把原始文件存到对象存储 `tenants/{tenantId}/stores/{storeId}/raw/...`（格式不符的也存，规则修正后可以重新解析）
5. `parseAndWrite`：缺列 → FORMAT_MISMATCH；错误行 > 1% → FORMAT_MISMATCH；否则在**一个事务**里写结构化表、行错误、批次状态、同步状态
6. 提交后发出事件（崩溃时由 `jobs/outbox.ts` 在 worker 启动时补发），删除临时文件

日志只能通过 `core/safe-log.ts` 输出白名单字段；告警（`shared/alert.ts`）的 details 只能放列名、规则名和计数，不能放单元格原文。
（009）入库告警的 details 另带批次的 `platform` 和 `shopType`（有值时），报表改版时能看出是哪个平台。

## 多平台（009）

- 平台差异来自服务端平台注册表 `server/src/platforms/`（`platform()`、`isPlatform`、`displayLabel`、`validShopType`）：目前有拼多多 `PDD` 和淘宝 `TAOBAO`（天猫店属于淘宝平台，店铺类型 `TMALL`）。
- 上传（`services/upload.service.ts`）：批次的 `platform`、`shopType` 从店铺绑定复制；插件带上的可选字段 `platform` 与绑定不一致时 409 `PLATFORM_MISMATCH`；`subKind` 按该平台注册表的 `subKinds` 校验。
- 实时推广快照的 `planType` 按该平台的 `planTypes` 校验。
- 订单唯一键为 (storeId, orderNo, lineNo)：ReportSpec 可以提供子订单号列（`OrderRow.lineNo`），没有时为空字符串（拼多多）。
- 插件接口：collect-errors 接受可选 `platform`（缺省 `PDD`，带店铺时须与店铺平台一致），按平台合并计数；collect-errors 和 sync-rounds 的错误码新增 `RISK_CONTROL`；
  `EXTENSION_DISABLED_KINDS` 除 `KIND[:SUB]` 外还接受 `PLATFORM/KIND[:SUB]`（例如 `TAOBAO/PROMO`，只停这个平台）。

## 新增或修改一种报表

1. 在 `core/rows.ts` 定义标准行（与平台无关）；需要新表时改 `prisma/schema.prisma` 并执行 `prisma migrate dev --name ...`
2. 写仓储 `repo/<name>.sql.ts`：UNNEST 批量 upsert，`WHERE 已有.sourceExportedAt <= EXCLUDED.sourceExportedAt`（较新者为准），**每条语句都带 tenantId 条件**，返回实际写入的 bizDate
3. 在 `writers.ts` 注册写入器；未识别的枚举值通过 `warnings` 返回，由处理任务在提交后告警
4. 在 `adapters/<平台>/reports/` 写 ReportSpec 并注册到 `ReportRegistry`（按 平台 / 店铺类型 / kind / subKind 查找，不在业务里写平台 if-else）。
   （009）同一平台下某种店铺类型的格式不同时，用 `registerSpec(spec, shopType)` 注册覆盖规格；不传 shopType 的规格对这个平台的所有店铺类型生效
5. 测试：`tests/integration/ingest/` 中补集成测试和跨租户用例

## ruleVersion 升级规则

ReportSpec 的 `ruleVersion` 形如 `pdd.order@2026-09.1`。列名别名、字段映射、校验规则或状态映射有任何变化都要升级版本号，
然后由运营方对受影响的日期范围发起重新解析（`POST /api/admin/ingest/reparse`）：只发一次 `rebuild.requested`，结果与重新上传同一批文件一致。

## M0 校准点

| 位置 | 内容 | 现状 |
|---|---|---|
| `adapters/pdd/reports/*`（T033、T044、T045、T049） | 拼多多各类报表的 ReportSpec | **未写**：列名要等 M0 真实报表；测试用 `tests/fixtures/ingest/test-*-spec.ts` 的虚构规格 |
| `packages/platform-rules` 的 `COLUMNS` / `STRIP` | 列名别名、插件本地剥离的列 | 留空 |
| `adapters/pdd/order-status-map.ts` | 订单状态 → 阶段；收货时间由哪一列推出 | 占位映射 |
| `adapters/pdd/refund-type-map.ts` | 退款状态 → RefundType | 占位映射；未知状态入库时 refundType 为空并标记，005 读取时按仅退款计 |
| `adapters/pdd/bill-type-map.ts` | 账单类型 → FeeKind | 占位映射 |
| `packages/platform-rules/src/pii.ts` 的 address 规则 | 详细地址识别 | 已知误报：「城市通勤 小区适用 路由器」会被拒收，M0 用真实商品标题测误报率 |
| `core/readers.ts` 的 xlsx 回退 | 流式读取失败时整体读取（≤ 20 MB） | 用真实导出文件确认 |
| `server/src/platforms/taobao.ts`（009） | 淘宝的子类、计划类型、ReportSpec | 全部为空、不注册；淘宝版 M0 后填写 |
| `packages/platform-rules/src/pii.ts` 的 maskedName 规则（009） | 打码姓名识别（如「张*」） | 只用合成数据验证，M0 用真实样本测误报率 |

## 其他

- 批次上的 `eventEmittedAt` 是一套独立的 outbox；以后可以迁移到 004 的共享 OutboxEvent 表。
- 原始文件保存 13 个月（`jobs/purge.ts`，每天 03:30），按覆盖结束日计算；店铺删除时由 `store.purge` 事件清空该店铺前缀。
- 替身：`DevSessionResolver`、`InMemoryStoreBindingLookup`、`AllowAllQuotaChecker`、`DevAdminTokenAuth`，上线前必须替换（T062）。
