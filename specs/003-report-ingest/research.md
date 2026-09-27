# Research: 报表上传与解析入库

**Feature**: 003-report-ingest | **Date**: 2026-09-23

沿用 005 research 的 R1（pnpm workspace：`server` + `web`）、R3（decimal.js）、R12（租户隔离两层防护）、
R14（M1 开工时锁定版本）。下面是 003 自己需要定下的问题。

---

## R1. 对象存储：腾讯云 COS 香港，走 S3 兼容接口（已确认）

- **Decision**: 代码只依赖 S3 兼容接口（`@aws-sdk/client-s3`），endpoint、bucket 和密钥全部走配置。
  选用 **COS 香港地域（ap-hongkong）**，用户已于 2026-09-23 确认。
- **Rationale**: 所有读写都由香港 VPS 上的服务端发起，插件和浏览器不直连存储。COS 香港与 VPS 同城，延迟低、链路稳定。
  R2 的优势是出流量免费，但我们只在重新解析时才读取原始文件，这个优势用不上。
  因为走的是 S3 接口，以后换成 R2 只需改配置。
- **Alternatives**: Cloudflare R2（出流量免费；从香港访问的稳定性需要实测）；VPS 本地磁盘（没有冗余，不能满足 13 个月保存）。
- **Note**: 已同步更新 CLAUDE.md 和 docs/PRD.md。

## R2. 上传链路：服务端中转，个人信息检查在队列中执行

- **Decision**:
  1. 插件以 multipart 方式 POST 到 `web` 的 Route Handler。请求线程只做鉴权、配额和大小校验，并计算 sha256：
     - 与已成功的批次重复时直接返回 DUPLICATE
     - 否则把文件写入 VPS 本地共享卷 `/data/incoming/{tenantId}/{storeId}/{batchId}`，创建 IngestBatch（RECEIVED），
       入队 `ingest.process`，返回 `202 {batchId}`
  2. worker 先定位表头（R3，只读取不保存），再做个人信息检查和店铺一致性检查。个人信息检查需要用表头来识别编号列；
     找不到表头时，前 20 行全部参与列名黑名单检查，所有列都按非编号列做内容检测：
     - 两项都通过：上传到对象存储 `tenants/{tenantId}/stores/{storeId}/raw/{kind}/{yyyy-mm}/{batchId}.{ext}`，再做表头校验和解析入库。
       「格式不符」的文件也会保存，供适配新格式时参考，规则修好后可以直接重新解析，不必让卖家重新上传
     - 任一项不通过：立即删除 incoming 文件，不保存
  3. 无论成功还是失败，incoming 文件在处理结束时都会删除；另有一个每小时运行的清理任务，删除超过 24 小时的残留文件。
- **Rationale**:
  - 宪章要求解析走队列，个人信息检查需要读完整份文件，本身就是解析，所以不能放在请求线程里。
  - FR-003 要求个人信息「不保存」：incoming 是处理期间的临时文件，只存在于本机，不进对象存储，
    不属于保留的数据。拒收时立即删除，最长也只保留 24 小时。
  - 用预签名 URL 让插件直传对象存储，会在检查之前就把文件存下来，违反 FR-003。
- **Alternatives**: 预签名直传（违反 FR-003）；在请求线程同步检查（违反宪章的队列要求，大文件还会超时）；
  在对象存储里放一个 incoming 前缀（不符合宪章规定的 `raw/` 路径约束，而且存储中会短暂出现未检查的内容）。
- **Constraint**: web 和 worker 必须部署在同一台主机上，共享 `/data/incoming` 卷。以后要多机部署时改为加密的临时存储，
  这一点写入部署文档。

## R3. 文件格式与编码

- **Decision**: 同时支持 CSV 和 XLSX。
  - CSV 流式读取，通过 BOM 和 GBK 探测识别 UTF-8 / GBK 编码
  - XLSX 用流式读取器（exceljs），只读第一个工作表。实现时发现 exceljs 的流式读取在 workbook.xml 位于 zip 包末尾时会出错；
    遇到这种情况，对不超过 20 MB 的文件改为整份读入重试，更大的文件判为无法读取并提示改用 CSV 导出【M0 确认拼多多 xlsx 的结构】
  - 允许报表在表头前有若干说明行：在前 20 行里选**命中必需列最多、且命中数 ≥ 必需列数一半**的那一行作为表头；
    这样即使报表缺列也能定位到表头，并准确报告缺了哪几列。没有一行达到一半时，视为「找不到表头」

  各类报表实际是什么格式，在 M0 样本中确认。
- **Rationale**: 拼多多各后台导出的格式不统一，常见 GBK 编码的 CSV，且带说明行。流式读取可以支撑 10 万行的文件而不占满内存。
- **Alternatives**: 整份读进内存（大文件有内存风险）。

## R4. 报表规格（ReportSpec）由平台适配器声明，通用引擎执行

- **Decision**: `server/src/adapters/pdd/reports/` 下每类报表一个 ReportSpec，内容包括：
  - `kind`、`subKind`、`ruleVersion`（形如 `pdd.order@2026-09.1`）
  - `requiredColumns`（标准字段 → 可接受的列名别名）、`optionalColumns`、`idColumns`（ID 类列，跳过手机号检测）
  - `rowSchema`（zod）、枚举映射引用、店铺标识列（可选）、导出时间的提取方式

  `server/src/ingest/core/` 是与平台无关的引擎：探测表头 → 解析列 → 逐行校验 → 统计错误 → 按 1% 阈值判定结果。
- **Rationale**: 宪章原则 V（新增平台只加适配器）和原则 IV（先校验字段）。报表改版时只需更新 ReportSpec 并升 ruleVersion。
- **Alternatives**: 每类报表手写一个解析器（重复代码多，难以统一做表头校验和错误统计）。

## R5. 个人信息检测

- **Decision**: 双层检测，任意一层命中就整份拒收，状态记为 REJECTED_PII，并告警。
  1. **列名黑名单**：收货人、收件人、买家姓名、手机、电话、联系方式、收货地址、详细地址等（完整清单放在适配器中）。
  2. **内容检测**（只检查非 ID 列的文本单元格）：
     - 手机号：`(?<!\d)1[3-9]\d{9}(?!\d)`，以及脱敏形式 `1[3-9]\d\*{4}\d{4}`
     - 地址：同时出现「省/市」与「区/县」与「路/街/号/弄/村」的文本

  检测结果只记录命中的列名和规则名，不记录命中的原始内容。
- **Rationale**: 宪章原则 I 的最后一道防线。跳过 ID 列，是为了避免订单号、SKU ID 中的长数字被误判为手机号。
  不记录命中内容，是为了避免日志里出现个人信息。
- **Alternatives**: 只用列名黑名单（备注里夹带手机号的情况防不住，US5-2）。
- **Risk**: 地址检测可能误伤商品标题。M0 用真实样本测误报率，需要时收紧规则。

## R6. 去重与「导出时间较新者为准」

- **Decision**:
  - **文件级**：`IngestBatch` 在 (tenantId, storeId, kind, fileSha256) 上建部分唯一索引，只约束 SUCCEEDED 和 PARTIAL 状态，
    重复上传返回 DUPLICATE（FR-006）。
  - **记录级**：`INSERT ... ON CONFLICT (唯一键) DO UPDATE ... WHERE excluded.source_exported_at >= t.source_exported_at`。
    导出时间较旧的报表后到时不会覆盖新数据；用 `RETURNING biz_date` 得到本次实际变化的日期范围（FR-018）。
  - 退款撤销：新的订单报表中退款字段为空，按「较新者为准」会直接清空旧的退款信息（FR-014），不需要特殊处理。
- **Rationale**: 上传顺序无论如何，最终结果都一样（SC-005）。
- **Alternatives**: 按上传时间取最新（乱序补传时会用旧数据覆盖新数据）。

## R7. 原子入库

- **Decision**: 一份报表的所有写入放在一个 Postgres 事务里：每 1000 行执行一次 upsert，同时写 IngestRowError 和批次状态。
  upsert 使用参数化的 `$executeRaw`（UNNEST 数组），因为 Prisma 的 `createMany` 不支持带条件的 `ON CONFLICT DO UPDATE`。
- **Rationale**: FR-011。10 万行的单事务在 Postgres 中是秒级操作，可以接受。
- **Guard**: raw SQL 不经过 005 R12 的 Prisma tenant 守卫。所以所有 raw SQL 只能写在 `ingest/repo/*.sql.ts` 中，
  函数的第一个参数是 TenantScope，SQL 中必须带 `tenant_id = $1`，并由跨租户负向测试覆盖。

## R8. 状态值与枚举映射

- **Decision**: 订单状态、退款状态、账单类型的映射放在 `adapters/pdd/` 中。
  - 退款：复用 005 的 `refund-type-map.ts`，只在「退款成功」类状态时输出 RefundType；申请中或已撤销时输出 null。
  - 账单：003 只保存 `rawType`，并用 005 的 `bill-type-map.ts` 判断是否能识别，不能识别时置 `rawTypeUnrecognized = true` 并告警；
    FeeKind 的映射仍然在 005 中进行。
  - 每条记录都保留原始状态值（`rawStatus`、`rawRefundStatus`）。
- **Rationale**: 映射只有一份，避免 003 和 005 口径不一致；保留原值，映射修正后可以重新解析（FR-009、FR-022）。

## R9. 重新解析

- **Decision**: 运营方调用 `POST /api/admin/ingest/reparse` → 入队 `ingest.reparse`。
  worker 找出该店铺、该类报表中覆盖日期与所选范围**有交集**、状态为 SUCCEEDED / PARTIAL / FORMAT_MISMATCH 且原始文件仍在保存期内的批次
  （按交集选，是为了让跨越范围边界的较新报表也被重放，避免边界附近残留旧规则解析出的结果），
  **按 exportedAt 从早到晚**逐个用当前 ruleVersion 重新解析，每个批次生成一条 `triggeredBy = REPARSE` 的子批次记录。
  全部完成后发出一次 `rebuild.requested`（005 contracts/jobs.md），逐批次的 `ingest.completed` 不再发出。
- **Rationale**: 按导出时间顺序重放，并沿用 R6 的「较新者为准」，结果与重新上传同一批文件完全一致（FR-021）。
  只发一次重建请求，避免对 005 连续触发大量增量任务。
- **Quota**: 重新解析和它触发的重建都是运营方为修正口径发起的操作，不计入租户配额；每次都写审计日志
  （005 contracts/jobs.md 中已写明 `reason` 以 `reparse:` 开头的重建不校验配额）。
- **Concurrency**: 重新解析期间设置 Redis 标记 `reparsing:{storeId}:{kind}` 并持有锁 `lock:ingest:{storeId}:{kind}`；
  同一店铺、同一类报表的 `ingest.process` 只检查这个标记，标记存在时延迟 30–60 秒重试，彼此之间仍然可以并发。

## R10. 保存期限

- **Decision**: 每天运行 `ingest.purge` 任务：删除 coverageTo 早于 13 个月前的批次对应的原始文件，
  并给批次打上 `rawPurgedAt`，批次元数据保留。店铺的待删除期（001 FR-017，30 天）满后，收到 `store.purge` 事件时删除 `tenants/{t}/stores/{s}/` 下的全部对象（001 research R10）。
- **Rationale**: 按覆盖日期计算保存期（FR-004），而对象存储的生命周期规则只能按对象创建时间计算，所以用任务来实现。

## R11. 配额与鉴权

- **Decision**: 复用 005 的 `QuotaChecker` 接口，新增 `checkUpload(scope, storeId, kind)`：
  - 店铺必须已绑定，且在套餐允许的店铺数以内
  - 同店、同类报表每小时最多 60 次上传（配置项）

  会话和店铺绑定来自 001/002。001 实现前使用开发替身，生产环境启动时检测到替身即拒绝启动（与 005 D1 的处理一致）。
- **Rationale**: 宪章原则 II（同步属于消耗资源的动作）。

## R12. 告警与合并

- **Decision**: 使用 005 T075 的 `shared/alert.ts`，告警键为 `{code}:{storeId}:{kind}`，
  30 分钟内同一个键只发一次，重复次数累加到这一条上（FR-020）。
- **Rationale**: 报表改版时每个店铺每次同步都会失败，不合并会造成告警风暴。

## R13. web 的 HTTP 层由 003 最先创建

- **Decision**: 003 负责创建 `web/` 的 Next.js 骨架，只包含 API Route Handler（上传、状态查询、管理接口），不含页面。
  005 的读接口和 006 的看板之后都加在这个骨架上。
- **Rationale**: 插件在 M1 就要上传，HTTP 入口不能等到 M2。这是对 005 research R1 的补充，不是冲突。
- **Limit**: 单文件上传上限 50 MB（约 30 万行 CSV）。Route Handler 用流式方式读取请求体并写入 incoming，不整份缓冲在内存中。
