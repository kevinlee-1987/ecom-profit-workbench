# extension — 电商利润助手浏览器插件（002、009）

在卖家已登录的平台商家后台里，只读导出自己店铺的四类报表，在本地去掉买家姓名、电话、地址后上传到本产品服务端。规格见 `specs/002-pdd-extension/`，多平台的改动见 `specs/009-taobao-platform/`。

（009）插件名改为「电商利润助手」，支持多个平台：拼多多 `PDD`、淘宝 `TAOBAO`（天猫店属于淘宝平台，店铺类型 `TMALL`）。同一个浏览器里可以同时采集几个平台，各自识别店铺、各自绑定、各自同步，互不影响。

## 当前状态（2026-09-28）

同步引擎、弹出面板和测试基础设施已完成；**拼多多、淘宝的适配器等各自的 M0 实测后再写**（宪章 2.0.0 原则 VI）。在那之前：

- 生产构建没有注册任何平台适配器，面板显示「这个版本还不能采集平台报表。」
- 开发和 e2e 构建注册两个测试适配器（列名和接口都是虚构的，生产包里没有这段代码）：
  - `src/adapters/mock/`，对接 `tests/mock-pdd/server.ts`（模拟拼多多后台，端口 3299）
  - `src/adapters/mock-taobao/`（009），对接 `tests/mock-taobao/server.ts`（模拟淘宝后台，端口 3298）：店铺类型、卖家中心和阿里妈妈两个登录范围、要求安全验证（RISK_CONTROL）等场景

## 命令

```bash
pnpm --filter @pdd-profit/extension dev          # 开发（服务端 http://localhost:3000）
pnpm --filter @pdd-profit/extension test         # 单元测试（会在 3299、3298 端口启动模拟后台）
pnpm --filter @pdd-profit/extension test:e2e     # 端到端测试（见下）
VITE_API_ORIGIN=https://… pnpm --filter @pdd-profit/extension build   # 生产构建；不设置 VITE_API_ORIGIN 会拒绝构建
pnpm --filter @pdd-profit/extension zip          # Chrome 和 Edge 的发布包
```

端到端测试：
- 用 Playwright 自带的 Chromium，因为品牌版 Chrome 137 起不再支持 `--load-extension`。首次运行前执行 `pnpm exec playwright install chromium`。
- 启动时会拉起模拟拼多多后台（3299）、模拟淘宝后台（3298，009）、服务端 worker 和 next dev（3100），数据库用 `pdd_e2e`。
- 与 web 的 e2e 共用这个库，两者不能同时跑。
- e2e 构建带固定公钥（`tests/e2e/dev-extension-key.json`），插件 ID 固定；服务端的 `EXTENSION_ID_ALLOWLIST` 要登记这个 ID。

## 结构

| 位置 | 作用 |
|---|---|
| `src/core/adapter.ts` | 平台适配器接口和错误码（contracts/platform-adapter.md）；（009）按平台注册：`registerAdapter` / `getAdapter(platform)` / `adapters()` |
| `src/core/transport.ts` | 后台请求 / 后台页面请求；两者都先核对允许调用清单 |
| `src/core/strip.ts`、`csv.ts` | 本地脱敏：解析 → 去列 → 提取省份 → 用共享规则 `scanPii` 自检 → 输出 |
| `src/core/jobs.ts` | SyncJob 状态机，每步先写入 chrome.storage 再返回 |
| `src/core/sync-runner.ts` | 一轮同步：导出 → 下载 → 脱敏 → 暂存 → 上传 → 等服务端结果；三次核对当前店铺 |
| `src/core/scheduler.ts` | 闹钟：日常 2–4 小时随机、推广每小时、实时每 15 分钟、tick 每分钟；（009）每个平台各自发起一轮，登录状态按 `平台/登录范围` 记录，平台没有绑定的店时不检查登录也不提醒 |
| `src/core/backfill.ts` | 绑定后回填 90 天，断点续传 |
| `src/core/status.ts` | 面板状态和图标角标；（009）面板按平台分卡片 |
| `src/core/controller.ts` | 处理弹出面板的请求（面板只显示，不直接改状态） |
| `src/adapters/` | 平台适配器；`hosts.ts` 是写进 host_permissions 的域名 |

## 【M0】待确认项

适配器在 M0 用真实店铺确认后填写。其他模块不依赖这些值：

1. **host 子域名**：商家后台、推广后台的具体域名，写进 `src/adapters/hosts.ts`，manifest 自动带上。
2. **店铺 ID 的来源**：`detectStore()` 从哪个接口或页面读取当前登录的店铺 ID 和名称。
3. **各类报表的导出方式**：
   - 四类报表各自的导出接口、查询是否生成的方式、下载地址是否需要额外参数；
   - 单次导出的最大天数（`maxRangeDays`）。
4. **请求方式**：各类报表能否在后台静默请求（M0 清单 D5）；不能时是否允许改用页面请求。
5. **实时推广接口**：`fetchRealtimePromo()` 读哪个接口，只读。
6. **STRIP 列名**：每类报表要去掉的个人信息列、地址列、定位表头的列、ID 列，写进 `packages/platform-rules` 对应平台的规则（`src/rules/pdd.ts`、`src/rules/taobao.ts`）的 `STRIP` 和 `COLUMNS`。
7. **内核版本**：紫鸟、AdsPower 当前的 Chromium 内核是否不低于 116。
8. **日常同步覆盖的天数**：`src/core/sync-plan.ts` 的 `REGULAR_RANGE_DAYS`，按真实的退款、结算周期调整。
9. （009）**淘宝版**：以上各项淘宝也要逐条确认；另有各类报表用到哪个登录范围（卖家中心 / 阿里妈妈，`loginScope`）、店铺类型（淘宝 / 天猫）从哪里识别、两类店铺的报表格式是否相同。清单见 `specs/009-taobao-platform/`。

## 怎样写平台适配器（拼多多、淘宝）

1. 在 `src/adapters/pdd/`（淘宝为 `src/adapters/<平台>/`）实现 `PlatformAdapter`，只通过 `Transport` 发请求（eslint 禁止适配器直接 `fetch`）。
2. 把用到的每个接口登记到允许调用清单，只能是读取和发起导出两类；`tests/unit/allowlist.test.ts` 会扫描源码逐个核对。
3. 在 `src/entrypoints/background.ts` 中用 `registerAdapter()` 注册，替换掉「无适配器」的状态。（009）淘宝适配器同样写在 `src/adapters/<平台>/` 并注册；可以同时注册几个平台。
4. （009）平台有几个独立登录的后台时（例如淘宝卖家中心和阿里妈妈），用 `primaryLoginScope`、`loginScopes` 登记各登录范围，`targets()` 中每类用 `loginScope` 标明用到哪个；`detectStore()` 返回 `shopType`（淘宝：`TAOBAO` / `TMALL`）。
5. 错误映射：
   - 登录过期 → `LOGIN_EXPIRED`
   - 限流 → `RATE_LIMITED`
   - 返回结构不对 → `ENTRY_CHANGED`
   - 后台请求被拒 → `TRANSPORT_REJECTED`
   - 网络问题 → `NETWORK`
   - （009）平台要求验证码、滑块或安全验证 → `RISK_CONTROL`（插件不自动处理：暂停这一类，提醒卖家去后台手动验证后点「重试」）

   `pageMarker` 只能是接口路径。

## 发布

- 改了 `packages/platform-rules` 的规则：必须升级 `RULES_VERSION`，同时发布插件新版本和服务端，并提高服务端的 `EXTENSION_MIN_VERSION`，让旧插件停止上传。（009）规则版本按平台，改哪个平台就升级哪个平台的 `RULES_VERSION`。
- 升级规则版本或插件版本后，「报表格式变化」暂停的类别会自动解除。（009）只看这家店所在平台的规则版本。
- （009）平台改版时可以远程停用某一类：服务端环境变量 `EXTENSION_DISABLED_KINDS` 写 `KIND[:SUB]`（所有平台）或 `PLATFORM/KIND[:SUB]`（只停这个平台，例如 `TAOBAO/PROMO`）。
- 商店描述和隐私声明见 `store/`。
