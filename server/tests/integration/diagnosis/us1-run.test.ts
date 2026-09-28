import { afterAll, describe, expect, it } from 'vitest';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { getRun } from '../../../src/diagnosis/repo/run.repo.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import { getRunView, listRunsView } from '../../../src/diagnosis/services/query.service.js';
import type { Finding, Report } from '../../../src/diagnosis/types.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { unbindStore } from '../../../src/tenancy/store.js';
import { closeShared } from '../auth/helpers.js';
import { allowAllQuota, diagnosisDeps, goodAnswer, NOW, RAW_NUMBER_ANSWER, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';

afterAll(closeShared);

/** 发起并执行一次体检，返回完成后的 run */
async function diagnose(deps: ReturnType<typeof diagnosisDeps>['deps'], tenantId: string, storeIds: string[] | 'all' = 'all', days = 7) {
  const r = await startRun(deps, tenantScope(tenantId), { storeIds, days, trigger: 'MANUAL', requestedBy: 'u1' });
  await runDiagnosis(deps, { tenantId, runId: r.runId });
  const run = await getRun(deps.db, tenantScope(tenantId), r.runId);
  return { ...(run as NonNullable<typeof run>), report: run?.report as unknown as Report, findings: run?.findings as unknown as Finding[] };
}

describe('一键 AI 体检（007 US1）', () => {
  it('场景 1：合格的模型输出被采用；推广 ROI 引用 2 个计划，总体判断引用合计 480.00 元；数字都来自 Facts；手动体检扣一次', async () => {
    const env = await seedDiagnosis();
    const quota = allowAllQuota();
    const { deps, queued } = diagnosisDeps(env, { quota });
    const run = await diagnose(deps, env.tenantId);
    expect(queued[0]).toMatchObject({ name: 'diagnosis.run', opts: { priority: 1 } });
    expect(run).toMatchObject({ status: 'DONE', generator: 'LLM', provider: 'deepseek', charged: true, templateReason: null });
    expect(quota.consumed).toBe(1);
    expect(run.report.summary).toBe('近 7 天推广合计约亏 480.00 元，请先处理亏钱的计划');
    const plans = run.findings.find((f) => f.checkId === 'roi.lossPlans' && f.storeId === env.stores[0]);
    expect(plans?.subjects.map((s) => s.name)).toEqual(['搜索-保温杯主推', '场景-雨伞']);
    expect(run.report.issues.find((i) => i.checkId === 'roi.lossPlans')?.title).toBe('搜索-保温杯主推 需要处理');
    const texts = run.findings.flatMap((f) => f.facts.map((x) => x.text));
    for (const i of run.report.issues) for (const n of i.explanation.match(/-?[\d,]+(\.\d+)?%?/g) ?? []) expect(texts.some((t) => t.includes(n))).toBe(true);
    expect(run.report.period).toEqual({ from: '2026-09-20', to: '2026-09-26', compareFrom: '2026-09-13', compareTo: '2026-09-19' });
  });

  it('009：混合平台租户——报告的店铺带平台标识；发给模型的内容中店铺是代号、平台名保留', async () => {
    const env = await seedDiagnosis();
    const [s1, s2] = env.stores as [string, string];
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId, id: s1 }, data: { name: '拼多多一号店' } });
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId, id: s2 }, data: { name: '天猫旗舰店', platform: 'TAOBAO', shopType: 'TMALL' } });
    const { deps, llm } = diagnosisDeps(env, { quota: allowAllQuota() });
    const run = await diagnose(deps, env.tenantId);
    expect(run.status).toBe('DONE');

    const view = await getRunView(env.deps.db, tenantScope(env.tenantId), run.id);
    expect('stores' in view ? view.stores : null).toEqual([
      { name: '拼多多一号店', platformLabel: '拼多多' },
      { name: '天猫旗舰店', platformLabel: '天猫' },
    ]);
    expect((await listRunsView(env.deps.db, tenantScope(env.tenantId), 1)).items[0]?.stores).toEqual([
      { name: '拼多多一号店', platformLabel: '拼多多' },
      { name: '天猫旗舰店', platformLabel: '天猫' },
    ]);

    const user = llm[0]?.requests[0]?.user ?? '';
    expect(user).not.toMatch(/拼多多一号店|天猫旗舰店/);
    expect(user).toContain('"platform":"拼多多"');
  });

  it('场景 3：第一次输出含裸数字 → 带失败原因重写一次 → 合格采用；两次都不合格 → 模板报告、VALIDATION_FAILED、仍扣次数', async () => {
    const env = await seedDiagnosis();
    const once = diagnosisDeps(env, { quota: allowAllQuota(), script: [[RAW_NUMBER_ANSWER, goodAnswer]] });
    const r1 = await diagnose(once.deps, env.tenantId);
    expect(r1).toMatchObject({ generator: 'LLM', charged: true });
    expect(once.llm[0]?.requests[1]?.user).toContain('RAW_NUMBER');
    expect((r1.validationLog as Array<{ passed: boolean }>).map((x) => x.passed)).toEqual([false, true]);

    const twice = diagnosisDeps(env, { quota: allowAllQuota(), script: [[RAW_NUMBER_ANSWER], [goodAnswer]] });
    const r2 = await diagnose(twice.deps, env.tenantId);
    expect(r2).toMatchObject({ generator: 'TEMPLATE', templateReason: 'VALIDATION_FAILED', charged: true });
    expect(twice.llm[1]?.requests).toHaveLength(0); // 校验不合格不换备用模型
    expect(r2.report.generator).toBe('TEMPLATE');
  });

  it('场景 4：默认模型超时 → 备用模型生成；两个都不可用 → 模板报告、LLM_UNAVAILABLE、不扣次数；超过 55 秒预算 → 不再调用模型', async () => {
    const env = await seedDiagnosis();
    const fallback = diagnosisDeps(env, { quota: allowAllQuota(), script: [[{ error: 'TIMEOUT' }], [goodAnswer]] });
    expect(await diagnose(fallback.deps, env.tenantId)).toMatchObject({ generator: 'LLM', provider: 'qwen' });

    const down = diagnosisDeps(env, { quota: allowAllQuota(), script: [[{ error: 'SERVER' }], [{ error: 'RATE_LIMIT' }]] });
    expect(await diagnose(down.deps, env.tenantId)).toMatchObject({ generator: 'TEMPLATE', templateReason: 'LLM_UNAVAILABLE', charged: false });

    let t = NOW.getTime();
    const late = diagnosisDeps(env, { quota: allowAllQuota(), clock: () => new Date(t) });
    const r = await startRun(late.deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    t += 56_000; // 排队了 56 秒
    await runDiagnosis(late.deps, { tenantId: env.tenantId, runId: r.runId });
    expect(await getRun(env.deps.db, tenantScope(env.tenantId), r.runId)).toMatchObject({ generator: 'TEMPLATE', templateReason: 'LLM_UNAVAILABLE', charged: false });
    expect(late.llm[0]?.requests).toHaveLength(0);
  });

  it('场景 5：次数不足 → 429 带重置日期，不创建体检', async () => {
    const env = await seedDiagnosis();
    const { deps, queued } = diagnosisDeps(env, { quota: { ...allowAllQuota(), peekAiDiagnosis: async () => ({ ok: false, limit: 3, used: 3, resetAt: '2026-10-01' }) } });
    await expect(startRun(deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' })).rejects.toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED', extra: { resetAt: '2026-10-01' } });
    expect(queued).toEqual([]);
    expect(await env.deps.db.diagnosisRun.count({ where: { tenantId: env.tenantId } })).toBe(0);
  });

  it('场景 6、7：店铺 2 的转化项数据不足、其他照常；报告完成后改数据，再读报告内容不变；订单超时报 data.syncStale', async () => {
    const env = await seedDiagnosis();
    const { deps } = diagnosisDeps(env, { quota: allowAllQuota() });
    const run = await diagnose(deps, env.tenantId);
    const s2 = env.stores[1] as string;
    expect(run.findings.find((f) => f.checkId === 'conv.lowPayConv' && f.storeId === s2)?.severity).toBe('INSUFFICIENT_DATA');
    expect(run.findings.find((f) => f.checkId === 'data.syncStale' && f.storeId === env.stores[0])?.severity).toBe('HIGH');
    await env.deps.db.profitDaily.updateMany({ where: { tenantId: env.tenantId }, data: { combinedProfit: '99999' } });
    const again = await getRun(env.deps.db, tenantScope(env.tenantId), run.id);
    expect(again?.report).toEqual(run.report);
  });

  it('同一租户连续发起两次 → 返回同一个 run，只扣一次；取数失败 → FAILED、不扣次数', async () => {
    const env = await seedDiagnosis();
    const quota = allowAllQuota();
    const { deps, queued } = diagnosisDeps(env, { quota });
    const a = await startRun(deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    const b = await startRun(deps, tenantScope(env.tenantId), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    expect(b).toEqual({ runId: a.runId, status: 'QUEUED', existing: true });
    expect(queued).toHaveLength(1);
    // 入队后店铺被解绑：取数时店铺已不是 ACTIVE → 失败
    await unbindStore({ db: env.deps.db, redis: env.auth.deps.redis }, env.who, env.stores[1] as string, { deleteData: false });
    expect(await runDiagnosis(deps, { tenantId: env.tenantId, runId: a.runId })).toBe('FAILED');
    expect(await getRun(env.deps.db, tenantScope(env.tenantId), a.runId)).toMatchObject({ status: 'FAILED', charged: false });
    expect(quota.consumed).toBe(0);
    // payload 中的租户与 run 不一致时不执行
    expect(await runDiagnosis(deps, { tenantId: 'other-tenant', runId: a.runId })).toBe('SKIPPED');
  });

  it('卡死的体检（进行中超过 5 分钟）在下次发起时标为 FAILED（STALE、不扣次数），不会永远占住「同时只有一个」', async () => {
    const env = await seedDiagnosis();
    const { deps } = diagnosisDeps(env, { quota: allowAllQuota() });
    const scope = tenantScope(env.tenantId);
    const a = await startRun(deps, scope, { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    await env.deps.db.diagnosisRun.updateMany({ where: { tenantId: env.tenantId, id: a.runId }, data: { status: 'GATHERING', createdAt: new Date(NOW.getTime() - 6 * 60_000) } });
    const b = await startRun(deps, scope, { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    expect(b.existing).toBe(false);
    expect(await getRun(env.deps.db, scope, a.runId)).toMatchObject({ status: 'FAILED', failureCode: 'STALE', charged: false });
    // 已标为 STALE 的任务之后才被 worker 取到 → 不执行
    expect(await runDiagnosis(deps, { tenantId: env.tenantId, runId: a.runId })).toBe('SKIPPED');
  });

  it('体检期间店铺 2 正在重算 → rebuildingStoreIds；免费版 7 天体检没有对比期、30 天 → 400', async () => {
    const env = await seedDiagnosis();
    await env.deps.db.storeProfitState.updateMany({ where: { tenantId: env.tenantId, storeId: env.stores[1] as string }, data: { rebuildingRunId: 'r' } });
    const { deps } = diagnosisDeps(env, { quota: allowAllQuota() });
    expect((await diagnose(deps, env.tenantId)).rebuildingStoreIds).toEqual([env.stores[1]]);

    const free = await seedDiagnosis({ plan: 'FREE' });
    await free.deps.db.store.updateMany({ where: { tenantId: free.tenantId, id: free.stores[1] as string }, data: { status: 'UNBOUND' } });
    const fd = diagnosisDeps(free, { quota: allowAllQuota() }).deps;
    const run = await diagnose(fd, free.tenantId, [free.stores[0] as string]);
    expect(run.compareFrom).toBeNull();
    expect(run.findings.find((f) => f.checkId === 'profit.trend')?.severity).toBe('OK');
    await expect(startRun(fd, tenantScope(free.tenantId), { storeIds: 'all', days: 30, trigger: 'MANUAL' })).rejects.toMatchObject({ status: 400 });
  });
});
