# Contract: 共享规则包 `packages/pdd-rules`

纯 TypeScript，不依赖任何运行时库，可以同时在 Node（server）和浏览器 Worker（extension）中运行。
**这是插件和服务端对报表格式和个人信息定义的唯一来源**（research R6）。

```ts
export const RULES_VERSION: string;               // 规则变化时升级；插件上传时通过 pluginVersion 间接体现

// 列名：标准字段 → 可接受的列名（与 003 ReportSpec 共用）
export const COLUMNS: Record<'ORDER' | 'BILL_FUND_DETAIL' | 'BILL_RECONCILIATION' | 'PROMO_FULL_SITE'
  | 'PROMO_SEARCH' | 'PROMO_SCENE' | 'PRODUCT', {
    required: Record<string, string[]>; optional: Record<string, string[]>; idFields: string[] }>;

// 个人信息
export const PII: {
  bannedHeaders: string[];                        // 收货人、收件人、买家姓名、手机、电话、联系方式、收货地址、详细地址…
  contentPatterns: { name: string; regex: RegExp }[];
};
/** 每类报表中要在本地去掉的列（按列名匹配），以及用来提取省份的地址列 */
export const STRIP: Record<string, { dropHeaders: string[]; addressHeader?: string; provinceHeader: '省份' }>;

export function extractProvince(address: string): string;   // 匹配不到时返回 '未知'
export function normalizeHeader(h: string): string;         // 去掉首尾空格，统一全角括号
export function scanPii(header: string[], rows: Iterable<string[]>, idColumnIdx: Set<number>):
  { hit: false } | { hit: true; columns: string[]; rules: string[] };
```

## 约束（每条都要有测试覆盖）

1. 对 STRIP 规则处理后的任意 fixture 再调用 `scanPii`，都不会命中列名黑名单。
2. `extractProvince`：34 个省级行政区、带或不带后缀、直辖市、自治区全称和简称都能识别；乱写的地址返回 '未知'，不会抛错。
3. server 的 `ingest/core/pii.ts` 和 extension 的自检都直接调用这里的 `scanPii`，任何一方都不重新实现。
4. 规则变化时必须升级 `RULES_VERSION`，并同时发布插件新版本和服务端；服务端通过 `minVersion` 强制旧插件升级。
