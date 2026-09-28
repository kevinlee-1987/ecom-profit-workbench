import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listPlans, updatePlan } from '../../../src/admin-config/plans.service.js';
import type { PlanLimits } from '../../../src/tenancy/plans.js';
import { ensurePlans } from '../../../src/tenancy/plans.js';
import { DbQuotaChecker } from '../../../src/tenancy/quota.js';
import { PlanVisibleRangeProvider } from '../../../src/tenancy/visible-from.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv } from '../../fixtures/dashboard/builders.js';
import { sharedClients } from '../ingest/helpers.js';

const OP = 'op-test-008-plans';
const { db, redis } = sharedClients();
let original: Array<{ code: string; name: string; limits: unknown }> = [];

/** 修改的是全局套餐：开始前保存原值，结束后恢复（research R11） */
beforeAll(async () => {
  await ensurePlans(db);
  original = (await db.plan.findMany()).map((p) => ({ code: p.code, name: p.name, limits: p.limits }));
  await db.platformConfig.deleteMany({ where: { key: 'plans' } });
});
afterAll(async () => {
  for (const p of original) await db.plan.update({ where: { code: p.code }, data: { name: p.name, limits: p.limits as object } });
  await db.platformConfig.deleteMany({ where: { key: 'plans' } });
  await db.auditLog.deleteMany({ where: { actorId: OP } });
  await closeShared();
});

/** 只保留指定套餐：注册时自动写入的内测套餐生效时间更晚，会盖过测试想要的套餐 */
async function tenantOn(plan: string, stores: number) {
  const env = await makeDashEnv(stores, { plan });
  await db.tenantPlan.deleteMany({ where: { tenantId: env.tenantId, planCode: { not: plan } } });
  return env;
}

async function current(code: string): Promise<{ name: string; limits: PlanLimits; version: number }> {
  const l = await listPlans(db);
  const p = l.items.find((i) => i.code === code);
  if (!p) throw new Error(`no plan ${code}`);
  return { name: p.name, limits: p.limits, version: l.version };
}

async function put(code: string, patch: Partial<PlanLimits>, over: Record<string, unknown> = {}) {
  const c = await current(code);
  return updatePlan({ db, redis }, OP, code, { name: c.name, limits: { ...c.limits, ...patch }, expectedVersion: c.version, reason: `测试调整 ${code}`, ...over });
}

/** 008 T020：套餐额度即时生效、重启不回退、调低店铺上限按 001 降级规则处理、审计 */
describe('套餐配置（008 US2）', () => {
  it('免费版每月体检次数 3 → 5：已用 3 次的租户立即可以再体检，已用次数不变', async () => {
    const env = await tenantOn('FREE', 1);
    const scope = tenantScope(env.tenantId);
    const quota = new DbQuotaChecker(db, redis);
    await put('FREE', { aiDiagnosisPerMonth: 3 });
    for (let i = 0; i < 3; i++) await db.$transaction((tx) => quota.consumeAiDiagnosis(scope, tx));
    expect((await quota.peekAiDiagnosis(scope)).ok).toBe(false);
    await put('FREE', { aiDiagnosisPerMonth: 5 });
    expect(await quota.peekAiDiagnosis(scope)).toMatchObject({ ok: true, limit: 5, used: 3 });
  });

  it('可查看天数、每月重算次数、每店每小时上传次数改后立即按新值判定', async () => {
    const env = await tenantOn('FREE', 1);
    const scope = tenantScope(env.tenantId);
    const store = env.stores[0] as string;
    await put('FREE', { visibleDays: 14, rebuildPerMonth: 0, uploadsPerHourPerStore: 1 });
    expect((await new PlanVisibleRangeProvider(db).get(scope)).visibleDays).toBe(14);
    const quota = new DbQuotaChecker(db, redis);
    expect((await quota.checkRebuild(scope, store)).ok).toBe(false);
    expect((await quota.checkUpload(scope, store, 'ORDER')).ok).toBe(true);
    expect((await quota.checkUpload(scope, store, 'ORDER')).ok).toBe(false);
  });

  it('店铺上限调低：dryRun 只统计不保存；保存后超出的店铺暂停同步、通知所有者、写 plan.changed；调高后恢复', async () => {
    const env = await tenantOn('PAID_3', 3);
    const scope = tenantScope(env.tenantId);
    const syncing = async () => db.store.count({ where: { tenantId: env.tenantId, status: 'ACTIVE', syncEnabled: true } });
    await put('PAID_3', { maxStores: 20 });

    const dry = await put('PAID_3', { maxStores: 2 }, { dryRun: true });
    expect(dry.overLimitTenants).toBeGreaterThanOrEqual(1);
    expect((await current('PAID_3')).limits.maxStores).toBe(20);
    expect(await syncing()).toBe(3);

    const saved = await put('PAID_3', { maxStores: 2 });
    expect(saved).toMatchObject({ item: { code: 'PAID_3', limits: { maxStores: 2 } } });
    expect(saved.paused).toBeGreaterThanOrEqual(1);
    expect(await syncing()).toBe(2);
    expect(await db.notification.count({ where: { tenantId: env.tenantId, type: 'SYNC_PAUSED_BY_PLAN' } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { tenantId: scope.tenantId, type: 'plan.changed' } })).toBeGreaterThanOrEqual(1);

    const raised = await put('PAID_3', { maxStores: 20 });
    expect(raised.resumed).toBeGreaterThanOrEqual(1);
    expect(await syncing()).toBe(3);
  });

  it('只改名称或其他额度时不动店铺：所有者自己暂停的店铺不会被重新打开，也不写 plan.changed', async () => {
    const env = await tenantOn('PAID_2', 2);
    const paused = env.stores[1] as string;
    await db.store.updateMany({ where: { tenantId: env.tenantId, id: paused }, data: { syncEnabled: false } });
    const events = () => db.outboxEvent.count({ where: { tenantId: env.tenantId, type: 'plan.changed' } });
    const before = await events();
    const r = await put('PAID_2', { rebuildPerMonth: 8 }, { name: '付费 5 店（改名）' });
    expect(r).toMatchObject({ paused: 0, resumed: 0 });
    expect((await db.store.findFirstOrThrow({ where: { tenantId: env.tenantId, id: paused } })).syncEnabled).toBe(false);
    expect(await events()).toBe(before);
  });

  it('重启时 ensurePlans 不覆盖修改；版本过期 409；未知套餐 404；额度不合法 400；列表带租户数', async () => {
    await put('PAID_1', { aiDiagnosisPerMonth: 42 });
    await ensurePlans(db);
    expect((await current('PAID_1')).limits.aiDiagnosisPerMonth).toBe(42);

    const c = await current('PAID_1');
    await expect(updatePlan({ db, redis }, OP, 'PAID_1', { name: c.name, limits: c.limits, expectedVersion: c.version - 1, reason: '过期' })).rejects.toMatchObject({ status: 409, code: 'CONFIG_CONFLICT' });
    await expect(updatePlan({ db, redis }, OP, 'VIP', { name: 'x', limits: c.limits, expectedVersion: c.version, reason: 'x' })).rejects.toMatchObject({ status: 404 });
    await expect(put('PAID_1', { visibleDays: 401 })).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
    await expect(put('PAID_1', {}, { reason: '' })).rejects.toMatchObject({ status: 400 });
    expect((await current('PAID_1')).version).toBe(c.version);

    const l = await listPlans(db);
    expect(l.items.map((i) => i.code)).toEqual(['BETA', 'FREE', 'PAID_1', 'PAID_2', 'PAID_3']);
    expect(l.items.find((i) => i.code === 'FREE')?.tenantCount).toBeGreaterThanOrEqual(1);
  });

  it('每次保存写 platform.plan.update 审计：平台级、前后值、原因、受影响租户数', async () => {
    await put('PAID_2', { rebuildPerMonth: 7 });
    const log = await db.auditLog.findFirst({ where: { actorId: OP, action: 'platform.plan.update', targetId: 'PAID_2' }, orderBy: { at: 'desc' } });
    expect(log).toMatchObject({ tenantId: null, actorType: 'OPERATOR', targetType: 'Plan', reason: '测试调整 PAID_2' });
    expect(log?.after).toMatchObject({ limits: { rebuildPerMonth: 7 }, affectedTenants: expect.any(Number) });
    expect(log?.before).toMatchObject({ limits: expect.any(Object), name: expect.any(String) });
  });
});
