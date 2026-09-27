import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveSessionUser, type UserContext } from '../../../src/auth/session-resolver.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { enforceStoreLimit, selectSyncStores, setPlan } from '../../../src/tenancy/plan-change.js';
import { DbQuotaChecker, monthPeriod, weekPeriod } from '../../../src/tenancy/quota.js';
import { bindStore, listStores } from '../../../src/tenancy/store.js';
import { visibleFrom } from '../../../src/tenancy/visible-from.js';
import { closeShared, login, makeAuthEnv, randomPhone, type AuthEnv } from '../auth/helpers.js';

afterAll(closeShared);

async function owner(env: AuthEnv): Promise<UserContext> {
  return resolveSessionUser(env.deps.db, (await login(env, randomPhone())).token);
}

describe('套餐与配额（001 US6）', () => {
  it('T044：20 个并发扣减额度为 3 的配额，恰好 3 个成功；BETA 不限；运营方发起的不计', async () => {
    const env = await makeAuthEnv();
    const o = await owner(env);
    const quota = new DbQuotaChecker(env.deps.db, env.deps.redis);
    await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'FREE', reason: 'test' });
    const results = await Promise.all(Array.from({ length: 20 }, () => quota.checkRebuild(o.scope, 's')));
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, resetAt: monthPeriod(new Date()).resetAt });
    expect(await quota.checkRebuild(o.scope, 's', { operatorInitiated: true })).toEqual({ ok: true });

    const beta = await owner(env);
    const many = await Promise.all(Array.from({ length: 10 }, () => quota.checkRebuild(beta.scope, 's')));
    expect(many.every((r) => r.ok)).toBe(true);
  });

  it('按月与按周重置：下个月 1 日（北京时间）额度恢复；每周自动体检一次', async () => {
    const env = await makeAuthEnv();
    const o = await owner(env);
    await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'FREE', reason: 'test' });
    let now = new Date('2026-09-30T15:30:00Z'); // 北京时间 9 月 30 日 23:30
    const quota = new DbQuotaChecker(env.deps.db, env.deps.redis, () => now);
    for (let i = 0; i < 3; i++) expect((await quota.checkRebuild(o.scope, 's')).ok).toBe(true);
    expect((await quota.checkRebuild(o.scope, 's')).ok).toBe(false);
    now = new Date('2026-09-30T16:30:00Z'); // 北京时间 10 月 1 日 00:30
    expect((await quota.checkRebuild(o.scope, 's')).ok).toBe(true);
    expect(monthPeriod(now)).toEqual({ start: '2026-10-01', resetAt: '2026-11-01' });

    expect(weekPeriod(new Date('2026-09-27T04:00:00Z'))).toEqual({ start: '2026-09-21', resetAt: '2026-09-28' }); // 周日
    expect((await quota.checkAutoDiagnosis(o.scope)).ok).toBe(true);
    expect((await quota.checkAutoDiagnosis(o.scope)).ok).toBe(false);
  });

  it('US6-2：AI 体检次数用完后拒绝，并给出下次重置的日期；peek 不扣减', async () => {
    const env = await makeAuthEnv();
    const o = await owner(env);
    await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'FREE', reason: 'test' });
    const quota = new DbQuotaChecker(env.deps.db, env.deps.redis);
    expect(await quota.peekAiDiagnosis(o.scope)).toMatchObject({ ok: true, limit: 3, used: 0 });
    for (let i = 0; i < 3; i++) await env.deps.db.$transaction((tx) => quota.consumeAiDiagnosis(o.scope, tx));
    const r = await env.deps.db.$transaction((tx) => quota.consumeAiDiagnosis(o.scope, tx));
    expect(r).toEqual({ ok: false, limit: 3, used: 3, resetAt: monthPeriod(new Date()).resetAt });
    expect(await quota.peekAiDiagnosis(o.scope)).toMatchObject({ ok: false, used: 3 });
  });

  it('US6-1：免费版只能看近 7 天；不限的套餐返回 null', async () => {
    const env = await makeAuthEnv();
    const o = await owner(env);
    expect(await visibleFrom(env.deps.db, o.scope)).toBeNull();
    await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'FREE', reason: 'test' });
    expect(await visibleFrom(env.deps.db, o.scope, new Date('2026-09-27T04:00:00Z'))).toBe('2026-09-21');
  });

  it('US6-3：从付费档 2 降为免费版，3 家店都保留，只有最早绑定的 1 家继续同步，所有者收到通知并可以改选；升级后恢复', async () => {
    const env = await makeAuthEnv();
    const o = await owner(env);
    await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'PAID_2', reason: '开通' });
    const ids: string[] = [];
    for (const n of ['1', '2', '3']) ids.push((await bindStore(env.deps, o, { platform: 'PDD', platformStoreId: `S${n}-${randomUUID().slice(0, 6)}`, storeName: `店 ${n}` })).storeId);

    const r = await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'FREE', reason: '到期未续费' });
    expect(r).toMatchObject({ planCode: 'FREE', paused: 2 });
    const stores = await listStores(env.deps.db, o.scope);
    expect(stores.map((s) => [s.storeId, s.status, s.syncEnabled])).toEqual([
      [ids[0], 'ACTIVE', true],
      [ids[1], 'ACTIVE', false],
      [ids[2], 'ACTIVE', false],
    ]);
    expect(await env.deps.db.notification.findMany({ where: { tenantId: o.scope.tenantId, type: 'SYNC_PAUSED_BY_PLAN' }, select: { userId: true } })).toEqual([{ userId: o.userId }]);
    expect(await env.deps.db.auditLog.count({ where: { tenantId: o.scope.tenantId, action: 'plan.set' } })).toBe(2);
    expect(await env.deps.db.outboxEvent.count({ where: { tenantId: o.scope.tenantId, type: 'plan.changed' } })).toBe(2);

    await expect(selectSyncStores(env.deps.db, o, { storeIds: [ids[1], ids[2]] })).rejects.toMatchObject({ code: 'PLAN_LIMIT' });
    await expect(selectSyncStores(env.deps.db, { ...o, role: 'ADMIN' }, { storeIds: [ids[2]] })).rejects.toMatchObject({ status: 403 });
    await selectSyncStores(env.deps.db, o, { storeIds: [ids[2]] });
    expect((await listStores(env.deps.db, o.scope)).filter((s) => s.syncEnabled).map((s) => s.storeId)).toEqual([ids[2]]);

    await setPlan(env.deps.db, 'op', o.scope.tenantId, { planCode: 'PAID_2', reason: '续费' });
    expect((await listStores(env.deps.db, o.scope)).every((s) => s.syncEnabled)).toBe(true);
    await env.deps.db.$transaction((tx) => enforceStoreLimit(tx, tenantScope(o.scope.tenantId)));
  });
});
