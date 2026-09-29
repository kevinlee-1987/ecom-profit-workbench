# Contract: 共享规则包 `packages/platform-rules`（原 `packages/pdd-rules`）

> （009）包已改名为 `packages/platform-rules`（包名 `@pdd-profit/platform-rules`），按平台拆分规则。
> 完整契约以 `specs/009-taobao-platform/contracts/platform-rules.md` 为准；本文件保留 002 的约束，接口已按现状更新。

纯 TypeScript，不依赖任何运行时库，可以同时在 Node（server）和浏览器 Worker（extension）中运行。
**这是插件和服务端对报表格式和个人信息定义的唯一来源**（research R6）。

```ts
// ---- 通用：所有平台共用（src/pii.ts、province.ts、normalize.ts）----
// 个人信息
export const PII: {
  bannedHeaders: string[];                        // 收货人、收件人、买家姓名、手机、电话、联系方式、收货地址、详细地址…
  contentPatterns: { name: string; regex: RegExp }[];   // （009）新增 maskedName：整格为打码的姓名，如「张*」「欧阳**」「张*三」
};
export function extractProvince(address: string): string;   // 匹配不到时返回 '未知'
export function normalizeHeader(h: string): string;         // 去掉首尾空格，统一全角括号
export function scanPii(header: string[], rows: Iterable<string[]>, idColumnIdx: Set<number>, rules?: PiiRules /* 默认 PII */):
  { hit: false } | { hit: true; columns: string[]; rules: string[] };
export function mergePii(a: PiiResult, b: PiiResult): PiiResult;

// ---- 按平台（009，src/rules/pdd.ts、rules/taobao.ts）----
export interface PlatformRules {
  RULES_VERSION: string;                          // 每个平台各一个；该平台规则变化时升级
  // 列名：标准字段 → 可接受的列名（与 003 ReportSpec 共用）。键由各平台自己定义，
  // 拼多多为 'ORDER' | 'BILL_FUND_DETAIL' | 'BILL_RECONCILIATION' | 'PROMO_FULL_SITE' | 'PROMO_SEARCH' | 'PROMO_SCENE' | 'PRODUCT'
  COLUMNS: Record<string, { required: Record<string, string[]>; optional: Record<string, string[]>; idFields: string[] }>;
  /** 每类报表中要在本地去掉的列（按列名匹配），以及用来提取省份的地址列 */
  STRIP: Record<string, { dropHeaders: string[]; addressHeader?: string; provinceHeader: '省份' }>;
  /** 按店铺类型覆盖（只有平台下不同店铺类型的报表格式不同时才用） */
  byShopType?: Record<string, Partial<Pick<PlatformRules, 'COLUMNS' | 'STRIP'>>>;
}
export function rulesFor(platform: string): PlatformRules;   // 'PDD' | 'TAOBAO'；未知平台抛错
```

（009）拼多多、淘宝的 COLUMNS 和 STRIP 目前都留空【M0 确认】。

## 约束（每条都要有测试覆盖）

1. 对 STRIP 规则处理后的任意 fixture 再调用 `scanPii`，都不会命中列名黑名单。
2. `extractProvince`：34 个省级行政区、带或不带后缀、直辖市、自治区全称和简称都能识别；乱写的地址返回 '未知'，不会抛错。
3. server 的 `ingest/core/pii.ts` 和 extension 的自检都直接调用这里的 `scanPii`，任何一方都不重新实现。
4. 规则变化时必须升级 `RULES_VERSION`，并同时发布插件新版本和服务端；服务端通过 `minVersion` 强制旧插件升级。
   （009）版本按平台：改哪个平台的规则就升级哪个平台的 `RULES_VERSION`，其他平台不变；插件暂停某一类时记下这家店所在平台的规则版本，只有该平台的版本变化才自动解除暂停。
5. （009）对任一平台的 STRIP 处理后的 fixture 调用 `scanPii`，都不命中（每个平台各自测试）；打码姓名规则不能误伤常见商品名【M0 用真实样本测误报】。
