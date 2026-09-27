import { afterAll, describe, expect, it } from 'vitest';
import { runDiagnosis } from '../../../src/diagnosis/jobs/diagnosis-run.js';
import { startRun } from '../../../src/diagnosis/services/run.service.js';
import type { PushDeps } from '../../../src/push/deps.js';
import { sendPushMessage } from '../../../src/push/jobs/push-send.js';
import { deleteConfig, getConfig, saveConfig, sendTest } from '../../../src/push/services/config.service.js';
import { enqueuePush } from '../../../src/push/services/enqueue.service.js';
import { pushReport } from '../../../src/push/services/report-push.js';
import { SecretBox } from '../../../src/shared/secret-box.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv, type DashEnv } from '../../fixtures/dashboard/builders.js';
import { allowAllQuota, diagnosisDeps, NOW, seedDiagnosis } from '../../fixtures/diagnosis/seed.js';
import { MockWeCom } from '../../mocks/wecom.js';

afterAll(closeShared);

const KEY = '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b9f0e';
const URL = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`;

function pushDeps(env: DashEnv, wecom: MockWeCom, clock = () => NOW) {
  const jobs: Array<{ name: string; data: Record<string, unknown>; opts: { jobId: string; delay?: number } }> = [];
  const deps: PushDeps = {
    db: env.deps.db,
    redis: env.auth.deps.redis,
    box: new SecretBox(Buffer.alloc(32, 9).toString('base64')),
    queue: { add: async (name, data, opts) => void jobs.push({ name, data, opts }) },
    appBaseUrl: 'https://app.example.com',
    fetchImpl: wecom.fetch,
    clock,
  };
  return { deps, jobs };
}
const scopeOf = (env: DashEnv) => tenantScope(env.tenantId);

describe('企业微信推送（007 US2）', () => {
  it('场景 1、2：合法地址保存成功（只返回脱敏地址）、测试消息送达；非法地址被拒绝；版本不一致 409', async () => {
    const env = await makeDashEnv(1);
    const wecom = new MockWeCom();
    const { deps } = pushDeps(env, wecom);
    await expect(saveConfig(deps, scopeOf(env), 'u1', { webhookUrl: 'https://evil.com/hook' })).rejects.toMatchObject({ status: 400 });
    const v = await saveConfig(deps, scopeOf(env), 'u1', { webhookUrl: URL });
    expect(v).toMatchObject({ configured: true, webhookMasked: '…key=1a2b****9f0e', enabled: { report: true, daily: true, weeklyAuto: true, notice: true }, version: 1 });
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(await sendTest(deps, scopeOf(env))).toEqual({ ok: true });
    expect(wecom.received[0]).toMatchObject({ url: URL, content: expect.stringContaining('已连通') });
    expect((await getConfig(deps, scopeOf(env))).lastTest?.ok).toBe(true);
    await expect(saveConfig(deps, scopeOf(env), 'u1', { enabled: { daily: false }, expectedVersion: 0 })).rejects.toMatchObject({ status: 409 });
    expect(await saveConfig(deps, scopeOf(env), 'u1', { enabled: { daily: false }, expectedVersion: 1 })).toMatchObject({ enabled: { daily: false }, version: 2 });
    for (let i = 0; i < 2; i++) await sendTest(deps, scopeOf(env));
    await expect(sendTest(deps, scopeOf(env))).rejects.toMatchObject({ status: 429 });
  });

  it('场景 3：体检完成后推送报告摘要（以链接结尾）；同一份报告只推一次；关闭「体检报告」后不推送', async () => {
    const env = await seedDiagnosis();
    const wecom = new MockWeCom();
    const { deps, jobs } = pushDeps(env, wecom);
    await saveConfig(deps, scopeOf(env), 'u1', { webhookUrl: URL });
    const d = diagnosisDeps(env, { quota: allowAllQuota(), onReportDone: (scope, runId) => pushReport(deps, scope, runId).then(() => undefined) });
    const r = await startRun(d.deps, scopeOf(env), { storeIds: 'all', days: 7, trigger: 'MANUAL' });
    await runDiagnosis(d.deps, { tenantId: env.tenantId, runId: r.runId });
    expect(jobs).toHaveLength(1);
    expect(await sendPushMessage(deps, jobs[0]?.data)).toBe('SENT');
    const msg = wecom.received[0]?.content ?? '';
    expect(msg.startsWith('**AI 体检：全部店铺（2 家）**')).toBe(true);
    expect(msg.endsWith(`[查看完整报告](https://app.example.com/diagnosis/${r.runId})`)).toBe(true);
    expect(msg).toContain('480.00 元');
    expect(await pushReport(deps, scopeOf(env), r.runId)).toBeNull(); // 同一 run 不重复
    expect(await sendPushMessage(deps, jobs[0]?.data)).toBe('SKIPPED');

    await saveConfig(deps, scopeOf(env), 'u1', { enabled: { report: false } });
    await env.deps.db.pushMessage.deleteMany({ where: { tenantId: env.tenantId } });
    expect(await pushReport(deps, scopeOf(env), r.runId)).toBeNull();
  });

  it('场景 4：Webhook 无效（93000）不重试、设置页显示原因；HTTP 500 按 30 秒 / 2 分钟 / 10 分钟重试 3 次后失败；错误信息不含地址', async () => {
    const env = await makeDashEnv(1);
    const wecom = new MockWeCom(['invalid']);
    const { deps, jobs } = pushDeps(env, wecom);
    await saveConfig(deps, scopeOf(env), 'u1', { webhookUrl: URL });
    const id = await enqueuePush(deps, scopeOf(env), { type: 'DAILY', dedupeKey: 'daily:x:1', content: '摘要', switch: 'daily' });
    expect(await sendPushMessage(deps, jobs[0]?.data)).toBe('FAILED');
    const cfg = await getConfig(deps, scopeOf(env));
    expect(cfg.lastSend).toMatchObject({ ok: false, error: expect.stringContaining('Webhook 无效') });
    expect(JSON.stringify(cfg)).not.toContain(KEY);
    expect(jobs).toHaveLength(1);
    expect(id).not.toBeNull();

    wecom.queue('http500', 'http500', 'http500', 'http500');
    await enqueuePush(deps, scopeOf(env), { type: 'DAILY', dedupeKey: 'daily:x:2', content: '摘要 2', switch: 'daily' });
    const outcomes = [];
    for (let i = 0; i < 4; i++) outcomes.push(await sendPushMessage(deps, jobs.at(-1)?.data));
    expect(outcomes).toEqual(['RETRY', 'RETRY', 'RETRY', 'FAILED']);
    expect(jobs.slice(-3).map((j) => j.opts.delay)).toEqual([30_000, 120_000, 600_000]);
    expect(await env.deps.db.pushMessage.findFirst({ where: { tenantId: env.tenantId, dedupeKey: 'daily:x:2' } })).toMatchObject({ status: 'FAILED', attempts: 4 });
  });

  it('限流：同一 Webhook 一分钟内第 21 条延后到下一分钟、不丢失；企业微信返回 45009 同样延后', async () => {
    const env = await makeDashEnv(1);
    const wecom = new MockWeCom();
    const { deps, jobs } = pushDeps(env, wecom, () => new Date(NOW.getTime() + 7 * 60_000 + 5_000));
    await saveConfig(deps, scopeOf(env), 'u1', { webhookUrl: URL });
    const out = [];
    for (let i = 0; i < 21; i++) {
      await enqueuePush(deps, scopeOf(env), { type: 'NOTICE_QUOTA', dedupeKey: `n:${i}`, content: `通知 ${i}`, switch: 'notice' });
      out.push(await sendPushMessage(deps, jobs.at(-1)?.data));
    }
    expect(out.filter((x) => x === 'SENT')).toHaveLength(20);
    expect(out[20]).toBe('DELAYED');
    expect(jobs.at(-1)?.opts.delay).toBe(55_000);

    const later = pushDeps(env, new MockWeCom(['rate']), () => new Date(NOW.getTime() + 9 * 60_000));
    await enqueuePush(later.deps, scopeOf(env), { type: 'NOTICE_QUOTA', dedupeKey: 'n:rate', content: '限流', switch: 'notice' });
    expect(await sendPushMessage(later.deps, later.jobs.at(-1)?.data)).toBe('DELAYED');
    expect(await env.deps.db.pushMessage.findFirst({ where: { tenantId: env.tenantId, dedupeKey: 'n:rate' } })).toMatchObject({ status: 'PENDING', attempts: 0 });
  });

  it('删除 Webhook 时未发送的消息被取消；没有配置时不创建消息', async () => {
    const env = await makeDashEnv(1);
    const { deps, jobs } = pushDeps(env, new MockWeCom());
    expect(await enqueuePush(deps, scopeOf(env), { type: 'DAILY', dedupeKey: 'd:0', content: 'x', switch: 'daily' })).toBeNull();
    await saveConfig(deps, scopeOf(env), 'u1', { webhookUrl: URL });
    await enqueuePush(deps, scopeOf(env), { type: 'DAILY', dedupeKey: 'd:1', content: 'x', switch: 'daily' });
    await deleteConfig(deps, scopeOf(env));
    expect(await env.deps.db.pushMessage.findFirst({ where: { tenantId: env.tenantId, dedupeKey: 'd:1' } })).toMatchObject({ status: 'CANCELLED' });
    expect(await sendPushMessage(deps, jobs.at(-1)?.data)).toBe('SKIPPED');
    expect((await getConfig(deps, scopeOf(env))).configured).toBe(false);
  });
});
