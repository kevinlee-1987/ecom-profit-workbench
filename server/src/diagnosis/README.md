# diagnosis — AI 体检（007）

一键体检：结论由规则计算，大模型只负责把结论写成自然语言；报告里的每个数字都来自系统算出的 Fact。规格见 `specs/007-ai-diagnosis-push/`。

## 流程

1. **发起**（`services/run.service.ts`）：校验统计期（7 或 30 天，不超过套餐可查看天数）和店铺（本租户 ACTIVE）→ 手动体检预检配额（不扣）→ 写 QUEUED 的 DiagnosisRun → 入队 `diagnosis`（手动 priority 1、每周自动 10）。
   同一租户同时只有一个进行中的体检（部分唯一索引），重复发起返回同一个。
   进行中超过 5 分钟的体检（worker 崩溃、入队失败）在下次发起时标为 FAILED（`STALE`，不扣次数），不会永远占住这个位置。
2. **取数**（`gather.ts`）：全部走 006 查询层，`systemDashboardScope` + 一次 RunSnapshot，保证与看板一致。
3. **清单**（`checks/`）：五类规则，阈值在 `thresholds.ts`。Fact 统一编号 F1、F2…，文字用 005 的格式化函数。
4. **代号化**（`alias.ts`）：发给模型的只有 店铺1 / 商品A / 计划1 和 Fact 的 key、说明、文字；发送前扫描真实名称和 ID，命中即中止、告警 `LLM_ALIAS_LEAK`、改用模板。
5. **写报告**（`jobs/diagnosis-run.ts`）：按当前生效的模型配置顺序调用（运营后台保存过就用后台配置，否则用环境变量 `LLM_PROVIDERS`，见 008 `admin-config/README.md`；每次体检开始时加载一次）；输出按 `report/validate.ts` 的六条规则校验，不合格同一个模型重写一次；模型出错换下一个；从发起算起 55 秒预算，到时用模板。
6. **完成**：同一事务写报告、DONE，并按规则扣次数；之后推送报告摘要（`push` 模块）。

## 占位符与校验

模型引用数字只能写 `{F12}`，系统再替换为 Fact.text。校验规则（`report/validate.ts`，contracts/llm.md 第 4 节）：
`SCHEMA`、`RAW_NUMBER`（去掉占位符、代号和「近 {统计期} 天」后不能有数字，全角也算）、`UNKNOWN_REF`、`UNKNOWN_ALIAS`、`WRITE_CLAIM`（「已为你」「已调整」等词表）、`MISSING_HIGH`。

## 配额

| 情况 | 是否扣手动次数 |
|---|---|
| 模型生成 | 扣 |
| 模型可用但两次校验都不合格 → 模板 | 扣（模型已产生费用，卖家也拿到了报告） |
| 模型全部不可用 / 超出预算 / 发现名称泄露 → 模板 | 不扣 |
| 系统失败（FAILED） | 不扣 |
| 每周自动体检 | 不扣手动次数，用 `autoDiagnosisPerWeek` |

## 修改清单或阈值

阈值是初始默认值【M0 校准】。新增或修改清单项时同时改：`specs/007-ai-diagnosis-push/contracts/checks.md`、`thresholds.ts`、`checks/*.ts`（含模板句式）、`report/template.ts` 的标题与建议、`tests/unit/diagnosis/checks.test.ts`。

## 数据保留与删除

DiagnosisRun 保存结论、代号表、报告快照，历史报告不随之后的数据变化；保留 13 个月（`jobs/retention.ts`）。
店铺或租户永久删除时由 `jobs/purge-handler.ts` 删除并确认 `diagnosis` 模块。
