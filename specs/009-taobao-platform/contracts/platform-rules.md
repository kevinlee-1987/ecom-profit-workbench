# Contract: 共享规则包 `@pdd-profit/platform-rules`（原 `@pdd-profit/pdd-rules`，002 contracts/pdd-rules.md）

纯 TypeScript，不依赖运行时库，server 和 extension 共用。

```ts
// 通用：所有平台共用的个人信息定义（插件自检与服务端拒收调用同一个函数）
export const PII: PiiRules;              // 新增 maskedName：整格为 1–2 个汉字 + 1–3 个 *
export function scanPii(header, rows, idColumnIdx, rules?): PiiResult;
export function mergePii(a, b): PiiResult;
export function extractProvince(address: string): string;
export function normalizeHeader(h: string): string;

// 按平台
export interface PlatformRules {
  RULES_VERSION: string;                 // 每个平台各一个
  COLUMNS: Record<ReportKey, ColumnSet>;  // ReportKey 由各平台自己定义
  STRIP: Record<ReportKey, StripSpec>;
  /** 按店铺类型覆盖（淘宝版 M0 发现格式不同时才用） */
  byShopType?: Record<string, Partial<Pick<PlatformRules, 'COLUMNS' | 'STRIP'>>>;
}
export function rulesFor(platform: 'PDD' | 'TAOBAO'): PlatformRules;
```

## 约束（在 002 contracts/pdd-rules.md 的基础上）

1. 对任一平台的 STRIP 处理后的 fixture 调用 `scanPii`，都不命中（每个平台各自测试）。
2. 新增的打码姓名规则不能误伤常见商品名。
   - 用拼多多、淘宝各一份脱敏样本测误报【M0】。
   - 在那之前只在单元测试里用合成数据验证。
3. 改任一平台的规则，MUST 升级该平台的 `RULES_VERSION`；其他平台的版本不变，插件只自动解除该平台的暂停。
4. 包改名只改导入路径，函数行为与原包一致；拼多多的现有测试全部照过。
