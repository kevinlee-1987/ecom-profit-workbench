# Contract: 模型调用、输出格式与报告校验

## 1. Provider 接口（`server/src/diagnosis/llm/provider.ts`）

```text
interface LlmProvider {
  name: string
  complete(req: { system: string; user: string; jsonSchema: object; timeoutMs: number }): Promise<{ text: string; usage: {inputTokens, outputTokens} }>
}
```

- 实现：`OpenAiCompatibleProvider`（POST `{baseUrl}/chat/completions`，`response_format` 要求 JSON 输出）
- 配置：`LLM_PROVIDERS='[{"name":"deepseek","baseUrl":"...","model":"...","apiKeyEnv":"DEEPSEEK_API_KEY"},{"name":"qwen",...}]'`，数组顺序即默认 → 备用
- 来源（008）：运营后台保存过模型配置后以后台为准（`admin-config/llm-source.ts` 的 `PlatformLlmSource`），否则用上面的环境变量；体检**每次开始时加载一次**，本次体检内沿用。出站请求经 `guardedFetch`（只许公网 https 域名、连接时校验 IP），被拦截时错误分类为 `URL_BLOCKED` 并告警 `LLM_URL_BLOCKED`
- 超时 25 秒；网络错误、超时、HTTP 429/5xx → 换下一个 provider；HTTP 4xx（除 429）→ 记为配置错误并告警，也换下一个
- 测试替身：`FakeLlmProvider(script)`，按脚本依次返回给定文本或抛出给定错误

## 2. 发送给模型的内容

**system**（固定文本，版本号写在 `diagnosis/llm/prompt.ts` 中）要点：
- 你是电商经营顾问，只根据给定的「检查结论」写诊断报告，不补充结论里没有的事实
- 引用任何数字时，必须写占位符（如 `{F12}`），不得自己写数字、不得计算
- 店铺、商品、计划只用给出的代号称呼
- 只给建议，不得声称已经执行或将要替卖家执行任何操作
- 输出严格符合 JSON Schema；使用简体中文；每条建议具体、可执行
- （009）不写死拼多多：每条结论的 `platform` 是店铺所在平台，给建议时按这个平台的后台来写。提示词版本 `PROMPT_VERSION = diagnosis-2026-09-28`

**user**（JSON）：

```json
{ "period": {"days": 7, "hasCompare": true},
  "findings": [
    { "checkId": "roi.lossPlans", "category": "ROI", "severity": "HIGH", "store": "店铺1",
      "subjects": ["计划1", "计划2"],
      "facts": [ {"key": "F12", "label": "计划1 估算亏损", "text": "250.00 元"} ] } ] }
```

只包含代号、Fact 的 key/label/text；不包含商品 ID、商家编码、SKU 规格、真实名称（research R4）。
发送前扫描 user 内容：出现任何真实店铺名、商品名、计划名 → 中止本次调用并告警 `LLM_ALIAS_LEAK`。

（009）每条 finding 另带 `"platform": "拼多多" | "淘宝" | "天猫" | null`（店铺所在平台的显示名，没有店铺时为 null）；店铺仍只用代号。
平台名不是隐私信息，本来就发给模型：泄露扫描时，与平台名相同的名称不算泄露。

## 3. 输出 JSON Schema

```json
{ "summary": "string (≤ 120 字)",
  "issues": [ { "checkId": "string", "title": "string (≤ 30 字)", "explanation": "string (≤ 200 字)",
                "suggestion": "string (≤ 200 字)", "factRefs": ["F12"] } ] }
```

issues 最多 12 条；顺序由系统按 severity 重排，不依赖模型。

## 4. 校验规则（全部通过才采用，research R3）

| # | 规则 | 失败码 |
|---|---|---|
| 1 | 通过 zod 解析，字段长度不超限 | `SCHEMA` |
| 2 | 去掉 `{F\d+}` 占位符后，summary、title、explanation、suggestion 中不含阿拉伯数字（全角数字同样视为数字）；唯一例外是「近 {n} 天」中的 n 等于本次统计期天数 | `RAW_NUMBER` |
| 3 | 占位符都在本次 Fact 列表中；factRefs 都存在；checkId 都存在 | `UNKNOWN_REF` |
| 4 | 出现的代号（`店铺\d+`、`商品[A-Z]+`、`计划\d+`）都在本次代号表中 | `UNKNOWN_ALIAS` |
| 5 | 不含写操作表述词表：已为你、已帮你、已调整、已修改、已暂停、已关闭、已开启、已提高、已降低、已下架、已改价、帮你调、为你调 | `WRITE_CLAIM` |
| 6 | 每个 severity = HIGH 的 Finding 至少被一个 issue 的 checkId 引用 | `MISSING_HIGH` |

- 首次不通过：把失败码和对应片段附在 user 末尾，要求重写一次（同一个 provider）
- 第二次仍不通过：`generator = TEMPLATE`，`templateReason = VALIDATION_FAILED`
- 通过：占位符替换为 Fact.text，代号替换为真实名称，存入 DiagnosisRun.report

## 5. 调用预算（SC-001：1 分钟内完成）

预算从 **DiagnosisRun.createdAt（卖家发起的时刻）** 起算，包含排队时间：排队 + 数据准备 ≤ 10 秒；默认模型 ≤ 25 秒；重写或切换备用模型 ≤ 20 秒。到 55 秒仍未得到合格输出 → 立即使用模板报告（`LLM_UNAVAILABLE`），不再发起新的模型调用。

为保证手动体检不被每周一的批量自动体检挡住，`diagnosis.run` 入队时 MANUAL 的 priority 为 1、WEEKLY_AUTO 为 10（BullMQ 中数字越小越先执行）。
