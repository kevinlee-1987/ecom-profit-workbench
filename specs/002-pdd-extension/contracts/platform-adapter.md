# Contract: 平台适配器接口（插件内部）

位置：`extension/src/core/adapter.ts`（接口），`extension/src/adapters/pdd/`（拼多多实现）。
同步引擎只通过这个接口和平台交互（宪章原则 V）。标 **【M0】** 的实现细节需要实测后才能填写。

（009）插件支持多个平台：`PLATFORMS = ['PDD', 'TAOBAO']`，天猫店属于淘宝平台，用店铺类型区分。适配器按平台注册，同一个浏览器里可以同时采集几个平台，各自识别店铺、各自同步。
开发和 e2e 构建注册两个测试适配器：`src/adapters/mock/`（对接 `tests/mock-pdd`，端口 3299）和 `src/adapters/mock-taobao/`（对接 `tests/mock-taobao`，端口 3298）；生产构建不含这段代码。

```ts
type ReportKind = 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT';
interface ReportTarget { kind: ReportKind; subKind?: string }
type Transport = 'BACKGROUND' | 'PAGE';          // research R3

type Platform = 'PDD' | 'TAOBAO';               // （009）

interface DetectedStore {
  platformStoreId: string;
  storeName: string;
  shopType?: string;                              // （009）淘宝平台识别到的店铺类型 'TAOBAO' | 'TMALL'；拼多多不带
}

interface TargetInfo {
  target: ReportTarget;
  transport: Transport;
  allowPageFallback: boolean;
  maxRangeDays: number;                           // 【M0】
  /** （009）这一类用到的登录范围（同一平台可能有几个独立登录的后台，例如淘宝卖家中心和阿里妈妈）；
   *  不填为适配器的主登录范围。某个范围登录过期时只跳过用到它的类别 */
  loginScope?: string;
}

interface PlatformAdapter {
  platform: Platform;                             // （009）原来只能是 'PDD'
  label: string;                                  // （009）平台显示名，面板和提醒里用
  shopTypeLabels?: Readonly<Record<string, string>>;  // （009）店铺类型的显示名（如 TMALL → 天猫）；没有店铺类型的平台不填，显示 label
  adapterVersion: string;                         // 采集逻辑有变化时升级；错误上报中会带上
  loginUrl: string;                               // 登录过期提醒里的跳转地址（主登录范围）
  primaryLoginScope?: string;                     // （009）主登录范围（识别店铺用的后台）；不填按 'default'
  /** （009）主登录范围以外的登录范围：显示名（例如「阿里妈妈」）和登录入口；
   *  主登录范围不在这里登记时，显示名为「{label}后台」、入口为 loginUrl */
  loginScopes?: Readonly<Record<string, { label: string; loginUrl: string }>>;

  /** 当前浏览器登录着哪家店；未登录时返回 null。【M0】从哪个接口或页面取店铺 ID */
  detectStore(): Promise<DetectedStore | null>;

  /** 登录是否有效；过期时返回 'EXPIRED'，并附上重新登录的地址。（009）按登录范围检查，不传为主登录范围 */
  checkLogin(scope?: string): Promise<{ state: 'OK' } | { state: 'EXPIRED'; loginUrl: string }>;

  /** 支持的报表，以及每类的约束 */
  targets(): TargetInfo[];

  /** 这一类报表的脱敏规则（去哪些列、地址列、定位表头的列、ID 列）；未配置时引擎不上传（暂停这一类） */
  stripRule(t: ReportTarget): StripRule | undefined;

  /** 以下三个方法按引擎指定的请求方式 mode 发请求（首选 targets().transport；TRANSPORT_REJECTED 且 allowPageFallback 时引擎改用 PAGE） */
  /** 发起导出；返回平台导出任务的标识（由适配器自己解释） */
  requestExport(t: ReportTarget, from: string, to: string, mode: Transport): Promise<{ ref: string }>;

  /** 查询导出是否生成完毕 */
  pollExport(t: ReportTarget, ref: string, mode: Transport): Promise<
    { state: 'PENDING' } | { state: 'READY'; downloadRef: string } | { state: 'FAILED'; code: string }>;

  /** 下载文件，返回原始字节，只保存在内存中（research R4） */
  download(t: ReportTarget, downloadRef: string, mode: Transport): Promise<{ bytes: ArrayBuffer; format: 'csv' | 'xlsx' }>;

  /** 读取今日各推广计划的实时花费，只读（FR-011）；不支持时返回 null */
  fetchRealtimePromo(): Promise<{ date: string; plans: { planId: string; planName: string; planType: string;
    spend: string; gmv: string }[] } | null>;
}

// （009）适配器按平台注册；同一平台重复注册时后注册的替换先注册的
function registerAdapter(a: PlatformAdapter): void;
function getAdapter(platform: Platform): PlatformAdapter | null;
function adapters(): PlatformAdapter[];          // 按注册顺序
```

## 错误约定

适配器抛出 `AdapterError { code, step, pageMarker }`，由引擎决定是重试、暂停还是上报。
`step` 取任务进行中的状态名（`EXPORT_REQUESTED`、`WAITING_EXPORT`、`DOWNLOADING` 等），与服务端 collect-errors 的取值一致（2026-09-28 实现时统一）。

| code | 含义 | 引擎的处理 |
|---|---|---|
| `LOGIN_EXPIRED` | 平台后台登录过期（009：按平台和登录范围记录，键为 `{platform}/{loginScope}`） | SKIPPED_LOGIN，角标提醒；只跳过用到这个登录范围的类别 |
| `RATE_LIMITED` | 平台提示操作过于频繁 | 逐步加大间隔后重试 |
| `EXPORT_TIMEOUT` | 超过 10 分钟仍未生成 | 重试（US2-4） |
| `ENTRY_CHANGED` | 接口或页面结构和预期不一致（疑似改版） | 暂停这一类，上报错误 |
| `TRANSPORT_REJECTED` | 后台请求被拒绝 | 如果这一类允许用 PAGE 方式，就改用 PAGE 重试一次，否则上报 |
| `NETWORK` | 网络错误 | 重试 |
| `RISK_CONTROL` | （009）平台要求验证码、滑块或安全验证 | 插件不自动处理：暂停这一类（任务进入 PAUSED_FORMAT），提醒「平台要求安全验证，请到后台手动完成验证后点「重试」」并附「去后台验证」入口；上报错误 |

`pageMarker` 只能是接口路径或页面路由标识，**不能包含任何报表内容、店铺经营数据或买家信息**。

## 约束（每条都要有测试覆盖）

1. 适配器中的任何方法都不能调用会改变店铺状态的接口（FR-008）。适配器模块要维护一份允许调用的接口清单，逐条列出，代码评审时核对。
2. 适配器只能访问 manifest 中 `host_permissions` 列出的域名。
3. `detectStore` 的结果不能被缓存超过 1 分钟，因为引擎要靠它发现账号切换（research R8）。
4. （009）各平台的同步相互独立：每个平台各自发起一轮；一个平台的登录过期、暂停、失败、远程停用，不影响另一个平台。平台还没有绑定任何店铺时，不检查它的登录，也不提醒。
5. （009）绑定缓存按 `(platform, platformStoreId)` 查找，防串店核对也用这对键。
