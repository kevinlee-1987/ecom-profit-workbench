# Research: 拼多多浏览器插件

**Feature**: 002-pdd-extension | **Date**: 2026-09-23

标 **【M0】** 的项现在只能做假设，要在 M0 用真实店铺确认。这些细节全部放在拼多多适配器里（R2），
其他模块不依赖它们的具体取值。

---

## R1. 工程与构建

- **Decision**: `extension/` 是 pnpm workspace 中的一个包，TypeScript 严格模式。
  构建使用 WXT（基于 Vite，支持 MV3，能同时产出 Chrome 和 Edge 的包和离线 zip），弹出面板用 React。
  版本在 M1 开工时用 Context7 核对后锁定。`manifest.minimum_chrome_version` 设为 116：MV3 Service Worker
  在这个版本之后，只要有进行中的 fetch 就不会被回收。**【M0】** 需要确认紫鸟、AdsPower 当前使用的内核版本不低于 116。
- **Rationale**: 与 web 端使用同一套技术栈；WXT 负责处理 manifest 和多浏览器打包这些重复工作。
- **Alternatives**: 纯 Vite + crxjs（需要自己维护多浏览器打包）；Plasmo（抽象层更重）。

## R2. 平台适配器与通用同步引擎

- **Decision**: `extension/src/core/` 是与平台无关的同步引擎，包括调度、任务状态机、脱敏与校验、上传、状态展示。
  `extension/src/adapters/pdd/` 实现 `PlatformAdapter` 接口（见 contracts/platform-adapter.md）：
  识别店铺、检测登录、各类报表的导出（发起导出 → 查询是否生成 → 下载）、单次导出的最大天数、
  读取实时推广花费，以及每类报表适用的请求方式（R3）。
  新增平台时只需要新增一个适配器并注册（宪章原则 V）。
- **Rationale**: 拼多多后台的细节变化最快，把它们隔离在适配器里，改版时只改适配器。

## R3. 后台静默请求，失败时退回在页面中请求（不伪造平台校验参数）

- **Decision**: 请求方式由适配器按报表类别声明，有两种：
  1. **BackgroundTransport**（默认，对应 FR-016）：在 Service Worker 中用 `fetch(..., {credentials: 'include'})` 请求拼多多后台接口。
     有 host 权限时，浏览器会带上卖家已登录的 Cookie。
  2. **PageTransport**（M0 发现第 1 种不可行时使用，对应 FR-016 中的退回方案）：
     用 `chrome.tabs.create({active: false})` 打开一个不抢焦点的后台页面，
     用 `chrome.scripting.executeScript({world: 'MAIN'})` 在这个页面中发起同样的请求，完成后关闭标签页。
     请求在真实页面中发出，由页面自己附加平台需要的参数。
- **明确不做**：不逆向、不伪造、不复现平台的反爬或校验参数；不修改请求头来冒充页面。
  如果某类报表两种方式都走不通，这一类就改为**只在卖家打开后台时，读取页面上导出按钮生成的文件**，或者暂不支持并在面板中说明。
  这与 spec「不做规避平台检测的处理」一致。
- **【M0】** 逐类确认：导出接口、发起导出后如何查询是否生成、下载地址是否需要额外参数、后台请求能否成功。
- **Rationale**: 静默同步体验最好，但拼多多后台很可能需要页面生成的参数；两种方式由适配器按类别切换，引擎不用改。

## R4. 原始文件只保存在插件的私有空间

- **Decision**: 不使用 `chrome.downloads`。下载地址用 fetch 取回为 ArrayBuffer，只在内存中处理。
  需要续传时（网络中断），先存入插件自己的 IndexedDB，按 24 小时过期；上传成功、放弃或过期后立即删除（FR-013）。
  **原始文件（未脱敏）从不写入 IndexedDB**：落盘前必须先完成脱敏（R5），续传时保存的只有脱敏后的文件。
- **Rationale**: 不经过卖家的下载文件夹，含买家信息的原件也就不会留在电脑上。

## R5. 本地脱敏、提取省份、脱敏后自检

- **Decision**:
  1. **解析**：CSV 用 `TextDecoder` 按 BOM、UTF-8、GBK 依次尝试解码；XLSX 用可以在 Worker 中运行的读取库，只读第一个工作表。
     表头前的说明行原样保留。
  2. **去列**：按共享规则包中该报表的「个人信息列」清单（R6）去掉整列。地址列去掉之前，先用省份提取器取出省份，写入新列「省份」。
     提取规则：匹配 34 个省级行政区名称，包括简称、带「省 / 市 / 自治区」后缀的写法和直辖市；匹配不到时填「未知」。
  3. **自检**（FR-012）：对脱敏后的内容再跑一遍与服务端**完全相同**的个人信息检测，包括列名黑名单和内容检测（R6）。
     只要命中，或者找不到预期的列（报表格式可能变了），就不上传，暂停这一类并上报错误。
  4. **输出**：CSV 统一输出为带 BOM 的 UTF-8（浏览器无法编码成 GBK），列顺序和说明行保持不变；XLSX 输出为单工作表的 XLSX。
     003 的读取器两种都支持。
- **Rationale**: 宪章原则 I 要求在本地剥离。自检和服务端用同一套规则，两道防线不会因为规则不一致而漏掉。

## R6. 共享规则包 `packages/pdd-rules`（跨功能影响）

- **Decision**: 新建一个纯 TypeScript、没有运行时依赖的 workspace 包 `packages/pdd-rules`，内容包括：
  - 四类报表的列名别名，也就是标准字段到可接受列名的对应，原本在 003 ReportSpec 中
  - 个人信息规则：列名黑名单和内容正则，原本在 003 `adapters/pdd/pii-rules.ts`
  - 每类报表的「个人信息列」清单和地址列
  - 省份提取器

  server（003 的 ReportSpec 和 scanPii）和 extension（R5）都从这个包导入。
- **跨功能影响**：003 T018 的文件位置从 `server/src/adapters/pdd/pii-rules.ts` 改为 `packages/pdd-rules/src/pii.ts`；
  003 T033、T044、T045、T049 中的列名别名也从这个包导入。
- **Rationale**: 插件和服务端必须对「哪些列是个人信息」「列名叫什么」有完全一致的认识，否则插件认为已经脱敏干净，服务端却拒收；
  或者更糟：两边的规则都有同一个漏洞。

## R7. 调度：闹钟 + 可以断点续跑的任务状态机

- **Decision**:
  - `chrome.alarms` 设置四个闹钟：
    - `sync-regular`：每次执行完，按 2–4 小时的随机间隔重新设置
    - `sync-promo`：每 60 分钟
    - `promo-realtime`：每 15 分钟
    - `tick`：有进行中的任务时每 1 分钟，推动任务往下走
  - 每个（店铺, 报表类别, 日期范围）是一个 SyncJob，状态依次为：`QUEUED → EXPORT_REQUESTED → WAITING_EXPORT → DOWNLOADING → STRIPPING → UPLOADING → WAITING_SERVER → DONE`，
    也可能进入 `FAILED` 或 `PAUSED_FORMAT`。每走一步都把状态写入 `chrome.storage.local`。
    Service Worker 被回收后重新启动，从保存的状态继续，不会从头再来。
  - 闹钟错过多次（比如电脑休眠）时只执行一次（US3-2）；同一店铺用 `chrome.storage.session` 中的锁保证同时只有一轮同步（FR-015）。
  - 限流和导出超时按 1、2、4、8…分钟逐步加大重试间隔，上限 60 分钟；单类失败不影响其他类别（FR-019）。
- **Rationale**: MV3 的 Service Worker 随时可能被回收，一次完整的同步可能要十几分钟，必须能断点续跑。

## R8. 防止串店

- **Decision**: 以下三个时间点都要调用 `adapter.detectStore()`，核对当前登录的平台店铺 ID：发起导出前、下载完成后、上传前（FR-005）。
  任何一次不一致，就中止这个任务、丢弃内存中的文件，状态记为 `ABORTED_STORE_CHANGED`。
  上传时带上 `platformStoreId`，由服务端再核对一次（003 返回 409 STORE_BINDING_MISMATCH），并检查报表中的店铺标识（003 FR-005）。
- **Rationale**: 在同一个浏览器里切换账号，是最可能把甲店数据传到乙店的情况。一共设了四道核对。

## R9. 登录本产品账号

- **Decision**: 插件点「登录」时，打开 web 端的 `/extension/connect` 页面。用户登录后，这个页面通过 `chrome.runtime.sendMessage` 把设备令牌交给插件。
  manifest 中的 `externally_connectable.matches` 只允许本产品的域名。
  令牌绑定租户、用户和设备，可以在 web 端撤销，插件把它存在 `chrome.storage.local`。
  服务端**只根据令牌**确定租户，不接受插件自己上报的 tenantId（宪章原则 II）。
- **Dependency**: 令牌的签发、刷新和撤销由 001 提供；001 实现前，使用开发环境的固定令牌替身。

## R10. 店铺绑定与转移（服务端归 001）

- **Decision**: 插件调用以下接口（契约见 contracts/server-api.md，服务端实现归 001）：
  - `POST /api/stores/bind`：返回 200 绑定成功；409 `BOUND_TO_OTHER_TENANT`（带 `canTransfer`）；
    403 `PLAN_LIMIT`；409 `TRANSFER_COOLDOWN`（冷却期内不能再次转移）
  - `POST /api/stores/transfer`：卖家确认后调用
- **已知风险与缓解**：服务端无法从技术上证明插件「真的登录着这家店」，因为插件上报的店铺 ID 可以被伪造。影响分析如下：
  - 攻击者把别人的店铺转移到自己名下，**拿不到**原租户的历史数据（FR-004 规定历史数据留在原租户）。
  - 之后的数据只能由真正登录着这家店后台的人上传。攻击者自己没有后台权限，就上传不了真实报表；
    而且 003 会核对报表内容中的店铺标识。
  - 所以最坏的情况是「占位、干扰」，而不是数据泄露。

  缓解措施：
  - 转移时立即通知原租户（站内信和企业微信推送）
  - 原租户可以随时转回
  - 同一家店 7 天内只能转移一次（冷却期），第二次需要联系客服
  - 每次转移都写审计日志
  - 同一个账号频繁尝试绑定时限流
- **Rationale**: 这个风险在灰色地带的采集模式下无法根除；通过影响分析确认它不会导致跨租户数据泄露，这是宪章原则 II 的底线。

## R11. 上传、实时推广快照、远程配置、错误上报（跨功能影响：003 新增三个接口）

- **Decision**:
  - 报表上传：使用 003 现有的 `POST /api/ingest/uploads`，然后轮询批次状态，直到进入终态。
  - **实时推广快照**（spec FR-011）：新增 `POST /api/ingest/promo-realtime`，请求体是 JSON。
    服务端按「店铺、计划、日期」保存最新的一份快照（`PromoRealtimeSnapshot`），只供 006 看板展示，不触发 005 重算。
  - **远程配置**：新增 `GET /api/extension/config`，返回
    - `minVersion`（FR-022）
    - `disabledKinds`：服务端可以远程停用某类采集，平台改版时先停掉，止损
    - 各闹钟的间隔（可以远程调整，默认值即 R7）
  - **错误上报**：新增 `POST /api/extension/collect-errors`，内容为 `{kind, step, code, pluginVersion, adapterVersion, pageMarker}`，
    **不包含报表内容**。服务端调用 003 的 `alert`，按类别和步骤合并告警（FR-023、SC-007）。

  这三个新接口都归 003（web 的 ingest 模块）实现，同步修改 003 的 contracts、data-model 和 tasks。

## R12. 权限清单

- **Decision**:
  - `permissions`：`storage`、`alarms`、`scripting`（PageTransport 要用）。
    不申请 `downloads`、`tabs`（`chrome.tabs.create` 不需要这个权限）、`cookies`、`<all_urls>`。
  - `host_permissions`：拼多多商家后台和推广后台的**具体子域名** **【M0】**（例如 `https://mms.pinduoduo.com/*`，以实测为准），加上本产品的 API 域名。
  - 状态提醒用插件图标上的角标（`chrome.action.setBadgeText`），不申请 `notifications` 权限。
- **Rationale**: FR-020；权限越少，商店审核越容易，卖家看到的风险提示也越少。

## R13. 历史回填

- **Decision**: 绑定后为每类报表生成回填任务：按 `adapter.maxRangeDays(kind)` **【M0】** 把 90 天切成若干段，从近到远执行，最近的数据最先出现；
  类别按订单 → 资金明细 → 推广 → 商品的顺序进行。进度写入 `chrome.storage.local`。
  回填只在当前没有日常同步时执行，每段之间随机间隔 20–60 秒，降低被平台限流的概率。
- **Rationale**: FR-018、SC-005。在平台允许的范围内尽快完成，同时不对平台造成集中压力。

## R14. 测试策略

- **Decision**:
  - **单元测试**（Vitest）：同步引擎的状态机、调度中的合并和锁、脱敏和自检（使用合成的报表 fixture，含姓名、电话、地址等列）、省份提取器、各种上传响应的处理
  - **适配器契约测试**：用 M0 录制并脱敏的拼多多接口响应作为 fixture，**不进 git**，没有时跳过
  - **端到端测试**（Playwright 加载插件）：在本地起一个模拟的拼多多后台（`extension/tests/mock-pdd/`），支持导出、生成、下载、登录过期、限流，
    配合 003 的测试服务端，完整跑一遍绑定 → 同步 → 上传
  - **兼容性**：在 Chrome、Edge、紫鸟、AdsPower 四种浏览器中人工跑一遍验收清单（SC-006）
- **Rationale**: 真实店铺无法用于自动化测试，模拟后台可以覆盖流程；适配器细节的正确性依赖 M0 录制的响应。
