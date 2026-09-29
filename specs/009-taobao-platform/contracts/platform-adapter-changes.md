# Contract: 插件平台适配器接口的修改（002 contracts/platform-adapter.md）

```ts
type Platform = 'PDD' | 'TAOBAO';

interface DetectedStore {
  platformStoreId: string;
  storeName: string;
  /** 只有多种店铺类型的平台才有：淘宝为 'TAOBAO' | 'TMALL' */
  shopType?: string;
}

interface TargetInfo {
  target: ReportTarget;
  transport: Transport;
  allowPageFallback: boolean;
  maxRangeDays: number;              // 【M0】
  /** 这一类用到哪个后台的登录；不填为适配器的主登录范围（拼多多只有 'default'，淘宝为 'seller' | 'alimama'【M0】） */
  loginScope?: string;
}

interface PlatformAdapter {
  platform: Platform;                // 与 platform-rules 的 RULE_PLATFORMS 是同一份清单
  label: string;                     // 平台显示名
  shopTypeLabels?: Record<string, string>;  // 店铺类型的显示名，例如 TMALL → 天猫
  adapterVersion: string;
  loginUrl: string;                  // 主登录范围的登录入口
  primaryLoginScope?: string;        // 主登录范围（识别店铺用的后台），不填为 'default'
  /** 主登录范围以外的登录范围：显示名和登录入口 */
  loginScopes?: Record<string, { label: string; loginUrl: string }>;
  detectStore(): Promise<DetectedStore | null>;
  /** 分范围检查登录；不传为主登录范围 */
  checkLogin(scope?: string): Promise<{ state: 'OK' } | { state: 'EXPIRED'; loginUrl: string }>;
  targets(): TargetInfo[];
  stripRule(t: ReportTarget): StripRule | undefined;   // 淘宝店、天猫店格式不同时【M0】再加店铺类型参数
  requestExport(…); pollExport(…); download(…);   // 不变
  fetchRealtimePromo(): Promise<RealtimePromo | null>;
}

// 注册：按平台
function registerAdapter(a: PlatformAdapter): void;
function getAdapter(platform: Platform): PlatformAdapter | null;
function adapters(): PlatformAdapter[];
```

## 错误约定的新增

| code | 含义 | 引擎的处理 |
|---|---|---|
| `RISK_CONTROL` | 平台弹出验证码、滑块或风控提示 | 暂停这一类；提醒「请在后台手动完成验证」并附后台入口；上报。插件不尝试自动处理（FR-015） |

## 约束（在 002 的基础上新增）

1. 各平台的同步相互独立：一个平台的登录过期、暂停、失败、远程停用，不影响另一个平台（FR-006）。
2. 防串店核对按 `(platform, platformStoreId)` 进行；绑定缓存查找也用这对键。
3. 淘宝适配器 MUST NOT 访问生意参谋中的市场、行业、竞品、搜索排行页面。允许读取的本店页面，作为允许调用清单的一部分逐条登记【M0】（FR-012）。
4. 阿里妈妈推广报表如果包含同一主体下的多家店，适配器只返回当前绑定店铺的数据，其余在插件内丢弃，不上传。
