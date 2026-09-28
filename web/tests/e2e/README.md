# 端到端测试（Playwright）

覆盖 006 看板（quickstart 人工验证第 1、2、5 条，T060）和 007 体检与推送（T052）的主流程。

## 运行

```bash
docker compose -f server/docker-compose.test.yml -p pdd-profit-test up -d   # PG 55532、Redis 56479、MinIO 59000
pnpm --filter @pdd-profit/web e2e
```

- 浏览器用本机安装的 Google Chrome（`channel: 'chrome'`）；没有 Chrome 时运行 `npx playwright install chromium`，并去掉 `playwright.config.ts` 里的 channel
- 端口：web 3100、企业微信 mock 3199，运行前要空闲

## 环境（`env.ts`）

- 独立的数据库 `pdd_e2e` 和 Redis 2 号库：每次运行前由 `server/scripts/e2e-prepare.ts` 建库、迁移并清空，不影响开发库和集成测试库（脚本只接受库名以 `_e2e` 结尾、Redis 库号不为 0 的地址）
- 启动顺序：企业微信 mock → worker（先执行 prepare）→ `next dev`；然后 globalSetup 运行 `server/scripts/e2e-seed.ts` 写入数据（`server/tests/fixtures/dashboard/seed.ts`），把各角色的会话保存到 `.auth/`（已忽略，不进 git）
- 企业微信：设置 `WECOM_MOCK_URL` 后，推送改发到本地 mock（只在非生产环境可用，登记为替身；生产环境设置会直接报错）
- 大模型：不配置密钥，体检报告由模板生成，结果稳定

## 测试数据

| 角色 | 数据 |
|---|---|
| 租户 A 所有者 `ownerA` | 3 家店；店铺 1 有示例亏钱计划（实际 ROI 3.00、保本 ROI 4.00、估算亏损 250.00）、今日实时快照、订单报表 25 小时未同步；店铺 3 已暂停同步 |
| 租户 A 只读成员 `viewerA` | 同上 |
| 租户 B `ownerB` | 免费版，1 家店 |
| 租户 C `ownerC` | 20 家店，用于保本 ROI 首屏耗时（见下方「性能」） |

手机视口（390×844）只运行带 `@mobile` 标记的截图用例，截图在 `test-results/` 下。

## 性能

e2e 跑在 `next dev` 上，页面渲染比生产慢数倍，首屏用例只防明显退化（默认 6 秒，`E2E_FIRST_SCREEN_BUDGET_MS` 可调）。
验证生产性能要用 `next build` + `next start`（生产环境会检查短信、验证码、推送密钥、大模型等配置，测量时可填占位值），再用 curl 带 `sid` 测首字节时间。

`next dev` 会在 `web/` 生成 `AGENTS.md`、`CLAUDE.md`（已忽略），并把 `next-env.d.ts` 改为引用 `.next/dev/types`，提交前用 `git checkout web/next-env.d.ts` 还原。
