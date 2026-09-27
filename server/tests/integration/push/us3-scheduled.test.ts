import { afterAll, describe, expect, it } from 'vitest';
import { openSystemDashboard } from '../../../src/dashboard/access.js';
import { getOverviewView } from '../../../src/dashboard/services/overview-view.js';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { weeklyFanout } from '../../../src/diagnosis/jobs/weekly-fanout.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import type { PushDeps } from '../../../src/push/deps.js';
import { dailyFanout } from '../../../src/push/jobs/daily-fanout.js';
import { saveConfig } from '../../../src/push/services/config.service.js';
import { pushReport } from '../../../src/push/services/report-push.js';
import { D, fmtMoney } from '../../../src/shared/decimal.js';
import { SecretBox } from '../../../src/shared/secret-box.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { seedDaily, seedPlans, type DashEnv } from '../../fixtures/dashboard/builders.js';
import { allowAllQuota, diagnosisDeps, NOW, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';

afterAll(closeShared);

const URL = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b9f0e';

function deps(env: DashEnv) {
  const jobs: Array<{ data: Record<string, unknown> }> = [];
  const push: PushDeps = {
    db: env.deps.db,
    redis: env.auth.deps.redis,
    box: new SecretBox(Buffer.alloc(32, 9).toString('base64')),
    queue: { add: async (_n, data) => void jobs.push({ data }) },
    appBaseUrl: 'https://app.example.com',
    clock: () => NOW,
  };
  const d = diagnosisDeps(env, { quota: allowAllQuota() }).deps;
  return { push, dash: { ...push, stores: env.deps.stores, visible: d.visible }, diag: d, jobs };
}
const messages = (env: DashEnv, type: 'DAILY' | 'REPORT') => env.deps.db.pushMessage.findMany({ where: { tenantId: env.tenantId, type } });

describe('定时推送（007 US3）', () => {
  it('场景 1、2：每日摘要的数字与看板「昨天」一致；有同步超时时开头提示数据可能不完整；亏钱计划只统计昨天', async () => {
    const env = await seedDiagnosis();
    const [s1, s2] = env.stores as [string, string];
    await seedDaily(env, [
      { storeId: s1, date: '2026-09-26', productId: 'P1', income: '1234.5', combinedProfit: '123.45' },
      { storeId: s2, date: '2026-09-26', productId: 'P9', income: '100', combinedProfit: '-20' },
    ]);
    await seedPlans(env, [{ storeId: s1, planId: 'PL1', window: 1, spend: '100', gmv: '200', actualRoi: '2', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '50', lossPer100: '50' }]);
    const { push, dash } = deps(env);
    await saveConfig(push, tenantScope(env.tenantId), 'u1', { webhookUrl: URL });
    expect(await dailyFanout(dash, { tenantIds: [env.tenantId] })).toBe(1);
    const [m] = await messages(env, 'DAILY');
    const ov = await getOverviewView(dash, await openSystemDashboard(dash, env.tenantId, { from: '2026-09-26', to: '2026-09-26' }, { view: 'overview', now: NOW }));
    const lines = m?.content.split('\n') ?? [];
    expect(lines[0]).toBe('**昨日经营摘要 2026-09-26**');
    expect(lines[1]).toMatch(/^数据可能不完整：店铺1 的订单数据超过 24 小时未同步/);
    expect(lines[2]).toBe(`销售额 ${fmtMoney(D(ov.totals.income))} 元｜综合利润 ${fmtMoney(D(ov.totals.combinedProfit))} 元（利润率 ${ov.totals.margin ? `${D(ov.totals.margin).times(100).toFixed(1)}%` : '—'}）`);
    expect(lines[3]).toBe('亏钱计划 1 个，估算亏损 50.00 元');
    expect(m?.content.endsWith('[打开看板](https://app.example.com/dashboard/overview?preset=yesterday)')).toBe(true);
    expect(m?.dedupeKey).toBe(`daily:${env.tenantId}:2026-09-26`);
  });

  it('场景 3：同一天重复触发只有一条；关闭每日摘要后不生成；没有配置的租户不执行', async () => {
    const env = await seedDiagnosis();
    const { push, dash } = deps(env);
    expect(await dailyFanout(dash, { tenantIds: [env.tenantId] })).toBe(0);
    await saveConfig(push, tenantScope(env.tenantId), 'u1', { webhookUrl: URL });
    await dailyFanout(dash, { tenantIds: [env.tenantId] });
    await dailyFanout(dash, { tenantIds: [env.tenantId] });
    expect(await messages(env, 'DAILY')).toHaveLength(1);
    await env.deps.db.pushMessage.deleteMany({ where: { tenantId: env.tenantId } });
    await saveConfig(push, tenantScope(env.tenantId), 'u1', { enabled: { daily: false } });
    expect(await dailyFanout(dash, { tenantIds: [env.tenantId] })).toBe(0);
  });

  it('场景 4、5：每周自动体检只执行一次、不扣手动次数、只看「每周自动体检」开关推送；手动体检的报告在关闭「体检报告」时不推送', async () => {
    const env = await seedDiagnosis();
    const { push, diag } = deps(env);
    let autoChecks = 0;
    const quota = { ...allowAllQuota(), checkAutoDiagnosis: async () => (autoChecks++, { ok: true as const }) };
    const d = { ...diag, quota, onReportDone: (scope: { tenantId: string }, runId: string) => pushReport(push, scope, runId).then(() => undefined) };
    await saveConfig(push, tenantScope(env.tenantId), 'u1', { webhookUrl: URL, enabled: { report: false, weeklyAuto: true } });
    expect(await weeklyFanout(d, { tenantIds: [env.tenantId] })).toBe(1);
    expect(await weeklyFanout(d, { tenantIds: [env.tenantId] })).toBe(0);
    expect(autoChecks).toBe(1);
    const runs = await env.deps.db.diagnosisRun.findMany({ where: { tenantId: env.tenantId } });
    expect(runs.map((r) => [r.trigger, r.isoWeek])).toEqual([['WEEKLY_AUTO', '2026-W39']]);
    await runDiagnosis(d, { tenantId: env.tenantId, runId: runs[0]?.id as string });
    expect(await env.deps.db.diagnosisRun.findFirst({ where: { tenantId: env.tenantId, id: runs[0]?.id as string } })).toMatchObject({ status: 'DONE', charged: false });
    expect(quota.consumed).toBe(0);
    const reports = await messages(env, 'REPORT');
    expect(reports).toHaveLength(1);
    expect(reports[0]?.content.startsWith('**每周自动体检：')).toBe(true);

    const manual = await startRun(d, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    await runDiagnosis(d, { tenantId: env.tenantId, runId: manual.runId });
    expect(await messages(env, 'REPORT')).toHaveLength(1);
  });

  it('每周自动体检：正有手动体检在进行、没有 ACTIVE 店铺时先跳过且不扣每周额度，之后的整点再触发会补上', async () => {
    const env = await seedDiagnosis();
    const { push, diag } = deps(env);
    let autoChecks = 0;
    const d = { ...diag, quota: { ...allowAllQuota(), checkAutoDiagnosis: async () => (autoChecks++, { ok: true as const }) } };
    await saveConfig(push, tenantScope(env.tenantId), 'u1', { webhookUrl: URL, enabled: { weeklyAuto: true } });
    const manual = await startRun(d, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    expect(await weeklyFanout(d, { tenantIds: [env.tenantId] })).toBe(0);
    expect(autoChecks).toBe(0);
    await runDiagnosis(d, { tenantId: env.tenantId, runId: manual.runId });
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId }, data: { status: 'UNBOUND' } });
    expect(await weeklyFanout(d, { tenantIds: [env.tenantId] })).toBe(0);
    expect(autoChecks).toBe(0);
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId }, data: { status: 'ACTIVE' } });
    expect(await weeklyFanout(d, { tenantIds: [env.tenantId] })).toBe(1);
    expect(autoChecks).toBe(1);
  });

  it('场景 6：关闭每周自动体检或没有配置的租户不执行', async () => {
    const env = await seedDiagnosis();
    const { push, diag } = deps(env);
    expect(await weeklyFanout(diag, { tenantIds: [env.tenantId] })).toBe(0);
    await saveConfig(push, tenantScope(env.tenantId), 'u1', { webhookUrl: URL, enabled: { weeklyAuto: false } });
    expect(await weeklyFanout(diag, { tenantIds: [env.tenantId] })).toBe(0);
    expect(await env.deps.db.diagnosisRun.count({ where: { tenantId: env.tenantId } })).toBe(0);
  });
});
