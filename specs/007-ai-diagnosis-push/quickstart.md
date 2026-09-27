# Quickstart: AI 体检与企业微信推送验证

**Feature**: 007-ai-diagnosis-push

> 按宪章原则 VI，M0 判断点通过之前不执行本文件。下面是实现完成后的验证步骤。

## 前置条件

- 006 已实现（含本功能的配套任务：`systemDashboardScope`、体检入口插槽）；001 最小集合已实现
- `docker compose -f server/docker-compose.test.yml up -d`
- 合成数据：复用 006 的 `server/tests/fixtures/dashboard/seed.ts`，另加 `server/tests/fixtures/diagnosis/seed.ts`：
  租户 A 店铺 1 有 2 个亏钱计划（估算亏损合计 480.00 元）、1 个退款率偏高的商品、订单报表 25 小时未同步；店铺 2 没有商品日数据
- 本地 mock 企业微信服务：`server/tests/mocks/wecom.ts`（记录收到的消息，可配置返回 errcode）
- 人工验证时配置真实模型：`LLM_PROVIDERS`、`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`；以及一个测试用企业微信群机器人

## 自动化测试

```bash
pnpm --filter server test -- diagnosis push   # 单元 + 集成（FakeLlmProvider、mock 企业微信）
pnpm --filter web test -- api/diagnosis api/push   # Route Handler 与负向清单
pnpm --filter server test -- leak             # 日志与响应中不出现完整 Webhook；发给模型的内容不含真实名称
```

## 人工验证

1. **体检（US1）**：租户 A 在看板点「一键体检」→ 1 分钟内出报告；「推广 ROI」列出 2 个计划、合计 480.00 元；
   「售后」列出退款率偏高的商品；「数据质量」提示订单报表未同步；店铺 2 的转化项为「数据不足」；点报告中的数字能展开依据
2. 在输入框输入「帮我看看店铺有什么问题」→ 发起体检；输入「昨天卖了多少」→ 固定回复
3. 把 `LLM_PROVIDERS` 的默认模型地址改成无效地址 → 自动用备用模型；两个都无效 → 模板报告，本月体检次数不变
4. 查看模型调用日志（开发环境打开请求体记录）：请求中只有「店铺1」「商品A」「计划1」这样的代号
5. 把租户设为免费版并用完 3 次 → 第 4 次被拒绝并显示重置日期
6. **推送（US2）**：管理员填入测试群机器人地址 → 测试消息送达；刷新页面只显示脱敏地址；只读成员看不到修改按钮；
   完成一次体检 → 群里收到摘要和「查看完整报告」链接
7. **定时（US3）**：手动触发 `push.daily-fanout` → 群里的昨日摘要与看板「昨天」的数字一致；
   手动触发 `diagnosis.weekly-fanout` 两次 → 只体检一次、只推送一次，手动体检次数不变
8. **通知（US4）**：模拟店铺被转出、订单报表超过 24 小时未同步 → 各收到一条；重复投递同一事件 → 不重复
9. **运营告警（US5）**：配置 `OPS_WECOM_WEBHOOK`，让订单报表缺一列上传 10 次 → 运营群只收到一条并显示累计次数，内容不含卖家经营数据

## 内测指标（M2）

- SC-003：请 5 位种子卖家读自己的体检报告，记录是否「指出了真实存在的问题」以及会采纳哪条建议
- 抽查 50 份报告，核对 SC-002（数字全部可追溯）
