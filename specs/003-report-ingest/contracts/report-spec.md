# Contract: 报表规格（适配器）与解析引擎

位置：适配器在 `server/src/adapters/pdd/reports/`；引擎在 `server/src/ingest/core/`。
引擎与平台无关，平台差异全部由 ReportSpec 声明（宪章原则 V）。

（009）报表规格注册表（`server/src/ingest/registry.ts`）的键为 `平台:店铺类型:类别:子类`，店铺类型和子类可以为空。
同一平台下不同店铺类型（淘宝店 / 天猫店）的报表格式不同时，可以用 `registerSpec(spec, shopType)` 按店铺类型注册覆盖规格；
查找 `spec(platform, kind, subKind, shopType)` 时先带店铺类型、再不带。批次的平台和店铺类型来自店铺绑定。
各平台的 ReportSpec 在各自的 M0 确认列名后注册（拼多多、淘宝目前都没有注册）。

```ts
type ReportKind = 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT';

interface ColumnDef {
  field: string;          // 标准字段名，如 'orderNo'、'sellerIncome'
  aliases: string[];      // 可接受的列名（去掉首尾空格、全角括号统一后再比较）
  isId?: boolean;         // ID 类列：跳过手机号内容检测（research R5）
}

interface ReportSpec<Row> {
  platform: string;                       // （009）平台注册表中的平台：'PDD' | 'TAOBAO'
  kind: ReportKind;
  subKind?: string;
  ruleVersion: string;                    // 规则变化时必须升级
  requiredColumns: ColumnDef[];
  optionalColumns: ColumnDef[];
  storeIdColumn?: string;                 // 报表中的店铺标识列（FR-005）
  exportedAt?: (preamble: string[]) => Date | null;   // 从表头前的说明行中提取导出时间
  rowSchema: ZodType<Row>;                // 原始单元格 → 标准化行；金额用 shared/decimal 解析
  bizDateOf: (row: Row) => string;        // YYYY-MM-DD，按 Asia/Shanghai
}
// （009）订单报表的 ReportSpec 可以提供子订单号列：标准行 OrderRow.lineNo（一笔订单多个商品时的行号）；
// 不提供时为空字符串，与拼多多一单一行的现状一致。

interface PiiRules {                       // 放在共享规则包中：packages/platform-rules/src/pii.ts（009 由 pdd-rules 改名；插件与服务端共用，所有平台共用）
  bannedHeaders: string[];
  contentPatterns: { name: string; regex: RegExp }[];
}

// ---- 引擎（纯函数 + 流式读取）----
function detectHeader(firstRows: string[][], spec: ReportSpec<unknown>):
  { found: true; headerIndex: number; columnMap: Map<string, number>; missing: string[]; unknown: string[] }
  | { found: false };   // 选命中必需列最多、且命中数 ≥ 一半的行；缺列时仍能 found，missing 列出缺失列

function scanPii(rows: AsyncIterable<string[]>, header: string[], idColumnIdx: Set<number>, rules: PiiRules):
  Promise<{ hit: false } | { hit: true; columns: string[]; rules: string[] }>;   // 不返回命中的具体内容

function parseRows<Row>(rows: AsyncIterable<string[]>, columnMap: Map<string, number>, spec: ReportSpec<Row>):
  Promise<{ ok: Row[]; errors: { rowNumber: number; field: string; rawValue: string; reason: string }[]; total: number }>;

function decide(total: number, errorCount: number): 'SUCCEEDED' | 'PARTIAL' | 'FORMAT_MISMATCH';   // 阈值 1%

function parseMoney(raw: string): Decimal;   // 千分位、「元」、括号负数、全角数字；无法精确解析时抛错
```

## 不变量（每条都要有测试覆盖）

1. `detectHeader` 能在前 20 行中找到表头；缺少部分必需列（但命中至少一半）时仍然 `found: true`，且 `missing` 列出缺失列；命中不足一半时 `found: false`。
   处理流程中，`detectHeader` 必须在 `scanPii` 之前调用，因为 `scanPii` 需要表头来识别编号列。
2. `scanPii` 对 ID 列中形似手机号的长数字不报命中；对备注中的手机号必定报命中。
3. `decide(1000, 10) = PARTIAL`，`decide(1000, 11) = FORMAT_MISMATCH`，`decide(0, 0) = SUCCEEDED`。
4. `parseMoney("1,234.50元") = 1234.50`，`parseMoney("(12.30)") = -12.30`；解析失败时抛错，不会返回 0。
5. 同一份文件用同一个 ruleVersion 解析两次，输出完全相同。
6. （009）入库告警（缺列、格式不符、无法识别的枚举等）的 details 带上批次的 `platform` 和 `shopType`（有值时），报表改版时能看出是哪个平台。
