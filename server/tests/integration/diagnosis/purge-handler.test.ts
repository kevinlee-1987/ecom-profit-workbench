import { afterAll, describe, expect, it } from 'vitest';
import { purgeStoreDiagnosis, purgeTenantDiagnosis } from '../../../src/diagnosis/jobs/purge-handler.js';
import { purgeExpiredDiagnosis, retentionCutoff } from '../../../src/diagnosis/jobs/retention.js';
import { PUSH_SCHEDULES } from '../../../src/push/worker.js';
import { EVENT_ROUTES } from '../../../src/shared/events.js';
import { REQUIRED_PURGE_MODULES } from '../../../src/tenancy/purge.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv, type DashEnv } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

async function seed(env: DashEnv, storeIds: string[], createdAt = new Date()) {
  const db = env.deps.db;
  await db.diagnosisRun.create({ data: { tenantId: env.tenantId, trigger: 'MANUAL', storeIds, periodFrom: new Date('2026-09-20'), periodTo: new Date('2026-09-26'), status: 'DONE', createdAt } });
  await db.pushMessage.create({ data: { tenantId: env.tenantId, type: 'DAILY', dedupeKey: `d:${Math.random()}`, content: 'x', createdAt } });
  await db.syncStaleNotice.create({ data: { tenantId: env.tenantId, storeId: storeIds[0] as string, kind: 'ORDER', staleSince: createdAt } });
}
const count = async (env: DashEnv) => {
  const w = { tenantId: env.tenantId };
  const db = env.deps.db;
  return [await db.diagnosisRun.count({ where: w }), await db.pushMessage.count({ where: w }), await db.syncStaleNotice.count({ where: w }), await db.pushConfig.count({ where: w })];
};

describe('007 的数据删除与保留期（T047、T048）', () => {
  it('store.purge：删除范围包含该店的体检和该店的超时记录；tenant.purge：删除全部 4 类；幂等', async () => {
    const env = await makeDashEnv(2);
    const [s1, s2] = env.stores as [string, string];
    await seed(env, [s1, s2]);
    await seed(env, [s2]);
    await env.deps.db.pushConfig.create({ data: { tenantId: env.tenantId, webhookCipher: new Uint8Array([1]), webhookMasked: 'x', updatedBy: 'u' } });
    await purgeStoreDiagnosis(env.deps.db, env.tenantId, s1);
    await purgeStoreDiagnosis(env.deps.db, env.tenantId, s1);
    expect(await count(env)).toEqual([1, 2, 1, 1]);
    await purgeTenantDiagnosis(env.deps.db, env.tenantId);
    await purgeTenantDiagnosis(env.deps.db, env.tenantId);
    expect(await count(env)).toEqual([0, 0, 0, 0]);
    expect(REQUIRED_PURGE_MODULES).toContain('diagnosis');
    for (const t of ['store.purge', 'tenant.purge', 'store.transferred', 'notify.requested'] as const) expect(EVENT_ROUTES[t]).toContain('push-events');
  });

  it('保留期：13 个月前的体检、推送记录、超时记录被删除，之后的保留', async () => {
    const env = await makeDashEnv(1);
    const now = new Date('2026-09-27T00:00:00Z');
    const cutoff = retentionCutoff(now);
    expect(cutoff.toISOString()).toBe('2025-08-27T00:00:00.000Z');
    await seed(env, env.stores, new Date(cutoff.getTime() - 1000));
    await seed(env, env.stores, new Date(cutoff.getTime() + 1000));
    await purgeExpiredDiagnosis(env.deps.db, now);
    expect(await count(env)).toEqual([1, 1, 1, 0]);
  });

  it('定时任务都按北京时间：每日摘要 9:00、每周一 9:00–23:00 每小时、每 10 分钟扫描、3:30 清理', () => {
    expect(PUSH_SCHEDULES.map((s) => [s.name, s.repeat.pattern, s.repeat.tz])).toEqual([
      ['push.daily-fanout', '0 9 * * *', 'Asia/Shanghai'],
      ['diagnosis.weekly-fanout', '0 9-23 * * 1', 'Asia/Shanghai'],
      ['push.sync-stale-scan', '*/10 * * * *', 'Asia/Shanghai'],
      ['diagnosis.retention', '30 3 * * *', 'Asia/Shanghai'],
    ]);
  });
});
