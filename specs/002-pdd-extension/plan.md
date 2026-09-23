# Implementation Plan: 拼多多浏览器插件（采集、脱敏、同步）

**Branch**: `002-pdd-extension` | **Date**: 2026-09-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-pdd-extension/spec.md`

## Summary

一个 MV3 插件：
- 通用同步引擎负责调度、断点续跑的任务状态机、脱敏与自检、上传；拼多多适配器负责识别店铺、检测登录、报表导出和下载、读取实时推广花费。
- 默认在 Service Worker 中静默请求；某类报表不可行时，改为在一个不抢焦点的后台页面中发请求。不伪造平台的校验参数。
- 下载的原始文件只在内存中处理，脱敏并用与服务端**同一套规则**自检后才上传。
- 新建共享规则包 `packages/pdd-rules`，统一插件和服务端对列名和个人信息的定义。
- 服务端配套：003 新增远程配置、实时推广快照、错误上报三个接口；001 提供令牌、绑定和转移。

## Technical Context

**Language/Version**: TypeScript（严格模式）；Chrome/Edge ≥ 116（MV3）

**Primary Dependencies**: WXT（构建）、React（弹出面板）、可以在 Worker 中运行的 XLSX 读写库、`packages/pdd-rules`（版本在 M1 开工时锁定）

**Storage**: `chrome.storage.local` / `chrome.storage.session`（状态）；IndexedDB（只存脱敏后的待上传文件，24 小时后删除）；插件本地不存买家信息

**Testing**: Vitest（单元测试）；Playwright 加载插件，配合模拟的拼多多后台 `mock-pdd` 和 003 测试服务端做端到端测试；四种浏览器人工验收

**Target Platform**: Chrome、Edge、紫鸟、AdsPower（Chromium 内核 ≥ 116【M0 确认】）

**Project Type**: 浏览器插件 + 共享规则包 + 服务端配套接口

**Performance Goals**: 90 天回填 ≤ 2 小时（SC-005）；10 万行报表在本地完成脱敏 ≤ 30 秒

**Constraints**: 只读；权限最小化；不伪造平台的校验参数；错误上报不含报表内容；原始文件不落盘

**Scale/Scope**: 每个浏览器环境 1 家店（可以切换）；每家店每天约 12–20 次报表同步、96 次实时读取

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| 原则 | 检查 | 结论 |
|---|---|---|
| I 只读自有数据 / 隐私 | 在本地去掉个人信息列并提取省份，再用和服务端同一套规则自检（R5、R6）；原始文件不落盘，不经过下载目录（R4）；适配器维护允许调用的接口清单，只读（contracts/platform-adapter.md 约束 1）；只采集自己店铺的四类报表和实时推广花费；采集优先级为报表导出 > 后台接口 > 读页面（FR-007）；错误上报不含报表内容，服务端还会校验 pageMarker | ✅ |
| II 多租户隔离 | 服务端只根据设备令牌确定租户（R9）；四道核对防止串店（R8）；店铺转移的影响已分析：不会发生跨租户数据泄露，最坏情况是占位干扰，已有通知、转回、冷却期、审计四项缓解（R10）；绑定和上传都会校验配额（001/003） | ✅ |
| III 精度与可追溯 | 插件不做计算，只按原样搬运报表；上传时带上下载时间和插件版本，服务端可以追溯 | ✅ |
| IV 解析防改版 | 适配器的错误码能区分「疑似改版」；错误上报会触发服务端告警；服务端可以远程停用某类采集、强制升级（R11）；自检不通过就暂停，不上传 | ✅ |
| V 适配器 | 引擎只依赖 PlatformAdapter 接口；拼多多的细节全部在 `adapters/pdd`（R2） | ✅ |
| VI 阶段门控 | 只产出设计文档；适配器中标【M0】的细节要等实测 | ✅ |

**Post-Design 复核**：
- 服务端无法证明插件确实登录着这家店，这是这种采集模式固有的限制。经过影响分析（R10），不会导致跨租户数据泄露，不违反原则 II；缓解措施已写入 001 的需求。
- 「后台静默」在 M0 中可能不可行。退回方案（PageTransport）使用真实页面发请求，不属于规避平台检测，与 spec 的假设一致。

复核后没有违规项。

## Project Structure

### Documentation (this feature)

```text
specs/002-pdd-extension/
├── plan.md
├── research.md          # R1–R14，标【M0】的项待实测
├── data-model.md        # 插件本地状态、003 新增的服务端实体、给 001 的需求
├── quickstart.md
├── contracts/
│   ├── platform-adapter.md
│   ├── server-api.md
│   └── pdd-rules.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/pdd-rules/                  # 新建：列名、个人信息规则、STRIP 规则、省份提取、scanPii（server 和 extension 共用）
├── src/{columns,pii,strip,province,index}.ts
└── tests/
extension/
├── wxt.config.ts                    # manifest：权限、host_permissions、externally_connectable、minimum_chrome_version
├── src/
│   ├── core/
│   │   ├── adapter.ts               # PlatformAdapter 接口和错误码
│   │   ├── transport.ts             # BackgroundTransport / PageTransport
│   │   ├── scheduler.ts             # 闹钟、随机间隔、合并、锁
│   │   ├── jobs.ts                  # SyncJob 状态机和持久化
│   │   ├── strip.ts                 # 解析 → 去列 → 提取省份 → 自检 → 输出
│   │   ├── uploader.ts              # 003 上传、轮询批次状态、处理各种结果
│   │   ├── backfill.ts
│   │   ├── realtime.ts
│   │   ├── remote-config.ts
│   │   ├── auth.ts
│   │   ├── binding.ts
│   │   └── errors-report.ts
│   ├── adapters/pdd/                # 拼多多实现（标【M0】的细节）+ 允许调用的接口清单
│   ├── entrypoints/
│   │   ├── background.ts            # Service Worker
│   │   └── popup/                   # React 弹出面板
│   └── storage/                     # chrome.storage 和 IndexedDB 的类型化封装
└── tests/{unit,e2e}/, tests/mock-pdd/
server/ 与 web/                      # 003 新增接口（见下方跨功能影响）
```

**Structure Decision**: `extension/` 和 `packages/pdd-rules/` 是 pnpm workspace 中的两个新包。
插件不引用 `server` 包，只共享 `pdd-rules`，因为插件不能把服务端代码打包进去。

**跨功能影响**（本次同步到 003；001 的需求记在 data-model §C）：
- **003**：
  - T018 的个人信息规则移到 `packages/pdd-rules`，T019 的 `scanPii` 改为直接调用规则包
  - ReportSpec 中的列名别名从规则包导入（T033、T044、T045、T049）
  - 新增 PromoRealtimeSnapshot 和 ExtensionErrorReport 两个实体
  - 新增三个接口：`GET /api/extension/config`、`POST /api/ingest/promo-realtime`、`POST /api/extension/collect-errors`
- **001**（尚未编写 spec）：设备令牌、connect 页面、StoreBinding 的唯一性和转移（7 天冷却期）、转移审计和通知。

## Complexity Tracking

> 宪章检查没有违规项，本节不需要填写。
