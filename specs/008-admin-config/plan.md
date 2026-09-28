# Implementation Plan: 运营后台：模型与套餐配置

**Branch**: `008-admin-config` | **Date**: 2026-09-28 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/008-admin-config/spec.md`

## Summary

在 001 的运营后台增加「模型配置」「套餐配置」两个标签页。
模型配置存入新的平台级表 `LlmProvider`，密钥用独立主密钥 AES-256-GCM 加密、只返回脱敏值；`PlatformConfig('llm')` 行存在即以数据库为准，否则沿用环境变量。
007 的体检依赖从固定的 Provider 列表改为每次体检开始时加载一次的 `LlmSource`；所有模型调用改走 `guardedFetch`（只许公网 https 域名，连接时校验解析出的 IP）。
套餐额度改以 `Plan` 表为唯一来源：`getCurrentPlan` 读表，`ensurePlans` 只补缺不覆盖；修改额度后对该套餐的租户执行 001 的 `enforceStoreLimit`。
所有写操作带版本号防并发覆盖，写 001 审计日志，只允许完成 TOTP 的运营方会话访问。

## Technical Context

**Language/Version**: TypeScript（严格模式，`noUncheckedIndexedAccess`），Node.js 24

**Primary Dependencies**: 沿用现有：Prisma 7、zod 4、Next.js 16（Route Handler 与运营后台页面）、ioredis（测试连接限流）；Node 内置 `https`（`guardedFetch`，research R4）。**不新增依赖**

**Storage**: PostgreSQL 新增 2 张平台级表 `LlmProvider`、`PlatformConfig`（data-model）；`Plan` 表结构不变、改为唯一来源

**Testing**: Vitest（单元：地址校验、IP 段判断、脱敏、额度校验；集成：配置读写、来源切换、体检取模型、配额即时生效、ensurePlans 不覆盖、审计、泄露扫描）；web 接口隔离扫描；本地 mock 模型服务（HTTPS 不便自签时，guardedFetch 的连接层可注入）

**Target Platform**: 香港 VPS（Docker + PM2），web 与 worker 分进程；两者都在每次使用时读库，无需进程间通知

**Project Type**: Web 服务（`server` 包新增 `admin-config` 模块 + `web` 运营后台页面与接口）

**Performance Goals**: 保存到生效 ≤ 下一次体检开始（无缓存）；`getCurrentPlan` 多一次主键查询，006 看板 p95 仍 ≤ 3 秒（T061 实测基线 ≤ 727 ms）

**Constraints**: 密钥明文不出现在任何响应、日志、告警、审计（SC-003）；只允许公网 https 模型地址；运营方会话以外一律 401；不影响卖家侧行为（除额度按新值执行）

**Scale/Scope**: 模型通常 2–5 个；套餐 5 个；运营方 1–3 人；调低店铺上限时逐个租户处理（MVP ≤ 50 个租户）

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 不采集任何平台数据；「测试连接」只发送固定测试文本，不含卖家数据；007 的代号化与真实名称扫描不变（FR-013） | ✅ |
| II 多租户隔离 | 新表是平台配置（与 `Plan`、`OperatorAccount` 同类），不是租户业务数据，登记为守卫的全局模型；只有运营方会话可读写，卖家与设备令牌一律 401，有逐接口负向测试；额度调整不绕过配额——所有消耗资源的动作仍先经 `getCurrentPlan` 校验；运营方修改配置写审计日志 | ✅ |
| III 钱的精度与口径 | 不涉及金额计算；额度为整数次数 / 天数；利润口径参数明确不在本功能范围（等 M0） | ✅ |
| IV 报表解析防改版 | 不解析报表；接口入参全部 zod 校验，额度 JSON 读取时也校验结构，行缺失时告警而非静默 | ✅ |
| V 平台适配器可扩展 | 模型接入仍是可插拔的 Provider（OpenAI 兼容）；新增厂商只需在后台添加，不改代码 | ✅ |
| VI 阶段门控与范围克制 | 不依赖 M0 实测结论；没有新基础设施、新依赖；未做缓存、未做厂商白名单、未做用量统计（YAGNI） | ✅ |

**Post-Design 复核**（Phase 1 之后）：
- 初稿用「模型行数为 0」判断是否退回环境变量，删光模型时会悄悄改用部署配置，违背 FR-011；改为以 `PlatformConfig('llm')` 行是否存在为准（R1）。
- 初稿只在保存时校验地址，存在 DNS 重绑定绕过；改为连接时校验解析出的 IP，并让环境变量配置的模型也走同一路径（R4）。
- 集成测试共用数据库，修改套餐额度会干扰其他测试；测试必须恢复原值（R11）。
- 复核后没有违规项，Complexity Tracking 不需要填写。

## Project Structure

### Documentation (this feature)

```text
specs/008-admin-config/
├── plan.md
├── research.md            # R1–R11
├── data-model.md          # LlmProvider、PlatformConfig、Plan 的新含义、审计动作、跨功能影响
├── quickstart.md
├── contracts/
│   └── admin-api.md       # 模型与套餐接口、错误码、测试连接提示、负向清单
├── checklists/requirements.md
└── tasks.md               # /speckit-tasks 生成
```

### Source Code (repository root)

```text
server/
├── prisma/schema.prisma                   # 新增 LlmProvider、PlatformConfig；迁移 admin_config
├── src/
│   ├── admin-config/
│   │   ├── url-guard.ts                   # parseProviderUrl、isBlockedIp、guardedFetch（R4）
│   │   ├── llm-providers.service.ts       # 列表、增改删、排序、测试连接、版本号与确认（R5、R7、R8）
│   │   ├── llm-source.ts                  # PlatformLlmSource：DB 优先、环境变量兜底（R1、R2）
│   │   ├── plans.service.ts               # 读取、校验、保存额度、dryRun、对租户执行 enforceStoreLimit（R6）
│   │   ├── config-version.ts              # PlatformConfig 版本号比较与递增
│   │   └── README.md
│   ├── shared/config/diagnosis-push.ts    # 增加 PLATFORM_SECRET_KEY 校验；环境变量模型改走 guardedFetch
│   ├── shared/tenant/prisma-guard.ts      # 全局模型清单加入 LlmProvider、PlatformConfig
│   ├── tenancy/plans.ts                   # DEFAULT_PLANS；ensurePlans 只补缺；getCurrentPlan 读表
│   └── diagnosis/
│       ├── deps.ts                        # llm: LlmSource
│       ├── factory.ts                     # 组装 PlatformLlmSource
│       ├── llm/openai-compatible.ts       # 默认 fetchImpl 改为 guardedFetch
│       └── jobs/diagnosis-run.ts          # 开始时 load() 一次
└── tests/
    ├── unit/admin-config/                 # url-guard、脱敏、额度校验
    └── integration/admin-config/          # 模型配置、来源切换、体检取模型、额度生效、审计、泄露扫描

web/
├── app/(admin)/admin/
│   ├── page.tsx                           # 增加「模型配置」「套餐配置」标签页
│   ├── LlmProvidersTab.tsx
│   └── PlansTab.tsx
├── app/api/admin/llm-providers/{route.ts, [id]/route.ts, order/route.ts, test/route.ts}
├── app/api/admin/plans/{route.ts, [code]/route.ts}
└── tests/api/admin-config.test.ts         # 路由扫描与负向清单
```

**Structure Decision**: 服务端新增 `admin-config` 模块承载平台级配置的读写；对 001（plans）、007（diagnosis）只做接口层面的最小改动。页面放进现有运营后台的标签页，不新增路由外壳。

## 跨功能同步

- 001：data-model §6 增加审计动作 `platform.llm.update`、`platform.plan.update`；research R11「套餐额度写在代码中」改为「以 Plan 表为准，代码值为初始化默认值」
- 007：contracts/llm.md 第 1 节补充「Provider 来源：运营后台配置优先，未配置时用环境变量；每次体检开始时加载」
- `docs/deploy.md`：新增 `PLATFORM_SECRET_KEY`；说明 `LLM_PROVIDERS` 只在后台未保存配置时使用
- `docs/PRD.md`：「AI 模型可插拔」一句补充「运营后台可随时切换」（本地版与线上版）

## Complexity Tracking

无违规项。
