import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { PushDeps } from '../../../src/push/deps.js';
import { onNotifyRequested, onStoreTransferred } from '../../../src/push/jobs/events.js';
import { syncStaleScan } from '../../../src/push/jobs/sync-stale-scan.js';
import { saveConfig } from '../../../src/push/services/config.service.js';
import { SecretBox } from '../../../src/shared/secret-box.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { transferStore } from '../../../src/tenancy/store.js';
import { closeShared, login, randomPhone } from '../auth/helpers.js';
import { resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { makeDashEnv, seedSync, type DashEnv } from '../../fixtures/dashboard/builders.js';

afterAll(closeShared);

const URL = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b9f0e';
const H = 3_600_000;

function deps(env: DashEnv, clock: () => Date = () => new Date()) {
  const jobs: string[] = [];
  const d: PushDeps = {
    db: env.deps.db,
    redis: env.auth.deps.redis,
    box: new SecretBox(Buffer.alloc(32, 9).toString('base64')),
    queue: { add: async (_n, _d, o) => void jobs.push(o.jobId) },
    appBaseUrl: 'https://app.example.com',
    clock,
  };
  return { d, jobs };
}
const msgs = (env: DashEnv) => env.deps.db.pushMessage.findMany({ where: { tenantId: env.tenantId }, orderBy: { createdAt: 'asc' } });

describe('系统通知推送（007 US4）', () => {
  it('场景 1、3：店铺被转出 → 原租户收到通知，新租户不收到；同一事件重复投递只有一条', async () => {
    const a = await makeDashEnv(1);
    const { d } = deps(a);
    await saveConfig(d, tenantScope(a.tenantId), 'u1', { webhookUrl: URL });
    const b = await login(a.auth, randomPhone());
    const store = await a.deps.db.store.findFirstOrThrow({ where: { tenantId: a.tenantId } });
    await transferStore({ db: a.deps.db, redis: a.auth.deps.redis }, await resolveSessionUser(a.deps.db, b.token), { platform: 'PDD', platformStoreId: store.platformStoreId, confirm: true });
    const ev = await a.deps.db.outboxEvent.findFirstOrThrow({ where: { tenantId: b.activeTenantId as string, type: 'store.transferred' } });
    await onStoreTransferred(d, ev.payload as Record<string, unknown>);
    await onStoreTransferred(d, ev.payload as Record<string, unknown>);
    const list = await msgs(a);
    expect(list.map((m) => m.type)).toEqual(['NOTICE_TRANSFER']);
    expect(list[0]?.content).toMatch(/^店铺 店铺1 已被转移到其他账号（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）。如非本人操作，请联系客服。$/);
    expect(await a.deps.db.pushMessage.count({ where: { tenantId: b.activeTenantId as string } })).toBe(0);
  });

  it('notify.requested：配额快用完、降级暂停同步推送；店铺转出和其他类型只保留站内信；未配置 Webhook 不报错', async () => {
    const env = await makeDashEnv(2);
    const { d } = deps(env);
    const id = () => randomUUID();
    expect(await onNotifyRequested(d, { tenantId: env.tenantId, type: 'QUOTA_NEAR_LIMIT', payload: { used: 2, limit: 3, resetAt: '2026-10-01' } }, id())).toBeNull(); // 未配置
    await saveConfig(d, tenantScope(env.tenantId), 'u1', { webhookUrl: URL });
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId, id: env.stores[1] as string }, data: { syncEnabled: false } });
    const e1 = id();
    await onNotifyRequested(d, { tenantId: env.tenantId, type: 'QUOTA_NEAR_LIMIT', payload: { used: 2, limit: 3, resetAt: '2026-10-01' } }, e1);
    await onNotifyRequested(d, { tenantId: env.tenantId, type: 'QUOTA_NEAR_LIMIT', payload: { used: 2, limit: 3, resetAt: '2026-10-01' } }, e1);
    await onNotifyRequested(d, { tenantId: env.tenantId, type: 'SYNC_PAUSED_BY_PLAN', payload: { pausedStores: 1, maxStores: 1 } }, id());
    expect(await onNotifyRequested(d, { tenantId: env.tenantId, type: 'STORE_TRANSFERRED_OUT', payload: {} }, id())).toBeNull();
    expect(await onNotifyRequested(d, { tenantId: env.tenantId, type: 'DELETE_SCHEDULED', payload: {} }, id())).toBeNull();
    expect((await msgs(env)).map((m) => [m.type, m.content])).toEqual([
      ['NOTICE_QUOTA', '本月体检额度已使用 2/3，2026-10-01 重置。'],
      ['NOTICE_SYNC_PAUSED', '套餐变更后，1 家店已暂停同步：店铺2。请在设置中选择保留的店铺或升级套餐。'],
    ]);
  });

  it('场景 2：订单报表超时 → 扫描推送一次；后续扫描不重复；恢复后写 resolvedAt；再次超时再推一次；暂停同步的店铺不推送；关闭系统提醒不推送', async () => {
    const env = await makeDashEnv(2);
    const [s1, s2] = env.stores as [string, string];
    let now = new Date();
    const { d } = deps(env, () => now);
    await saveConfig(d, tenantScope(env.tenantId), 'u1', { webhookUrl: URL });
    const ok = (h: number) => (['BILL', 'PROMO', 'PRODUCT'] as const).map((kind) => ({ kind, lastSuccessAt: new Date(now.getTime() - h * H) }));
    await seedSync(env, s1, [{ kind: 'ORDER', lastSuccessAt: new Date(now.getTime() - 25 * H) }, ...ok(1)]);
    await seedSync(env, s2, [{ kind: 'ORDER', lastSuccessAt: new Date(now.getTime() - 40 * H) }, ...ok(1)]);
    await env.deps.db.store.updateMany({ where: { tenantId: env.tenantId, id: s2 }, data: { syncEnabled: false } });

    expect(await syncStaleScan(d, { tenantIds: [env.tenantId] })).toBe(1);
    expect(await syncStaleScan(d, { tenantIds: [env.tenantId] })).toBe(0);
    const first = await msgs(env);
    expect(first.map((m) => m.type)).toEqual(['NOTICE_SYNC_STALE']);
    expect(first[0]?.content).toMatch(/^店铺1 的订单报表已超过 24 小时未同步（上次成功：/);

    // 恢复
    await env.deps.db.syncStatus.updateMany({ where: { tenantId: env.tenantId, storeId: s1, kind: 'ORDER' }, data: { lastSuccessAt: now } });
    await syncStaleScan(d, { tenantIds: [env.tenantId] });
    expect(await env.deps.db.syncStaleNotice.findFirst({ where: { tenantId: env.tenantId, storeId: s1 } })).toMatchObject({ resolvedAt: now });
    // 又一次超时：新的 staleSince → 再推一次
    now = new Date(now.getTime() + 30 * H);
    await env.deps.db.syncStatus.updateMany({ where: { tenantId: env.tenantId, storeId: s1, kind: { in: ['BILL', 'PROMO', 'PRODUCT'] } }, data: { lastSuccessAt: new Date(now.getTime() - H) } });
    expect(await syncStaleScan(d, { tenantIds: [env.tenantId] })).toBe(1);
    expect(await env.deps.db.pushMessage.count({ where: { tenantId: env.tenantId, type: 'NOTICE_SYNC_STALE' } })).toBe(2);

    await saveConfig(d, tenantScope(env.tenantId), 'u1', { enabled: { notice: false } });
    now = new Date(now.getTime() + 30 * H);
    expect(await syncStaleScan(d, { tenantIds: [env.tenantId] })).toBe(0);
  });
});
