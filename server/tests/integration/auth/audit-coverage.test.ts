import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { Prisma } from '../../../src/generated/prisma/client.js';
import { setUserStatus } from '../../../src/auth/admin.service.js';
import { issueLoginLink } from '../../../src/auth/one-time-link.js';
import { createOperator } from '../../../src/auth/operator-auth.js';
import { resolveSessionUser } from '../../../src/auth/session-resolver.js';
import { createProvider, testConnection } from '../../../src/admin-config/llm-providers.service.js';
import { listPlans, updatePlan } from '../../../src/admin-config/plans.service.js';
import { requestReparse } from '../../../src/ingest/services/reparse.service.js';
import { acceptOwnershipTransfer, changeRole, invite, removeMember, requestOwnershipTransfer } from '../../../src/tenancy/membership.js';
import { setPlan } from '../../../src/tenancy/plan-change.js';
import { DbPurgeAcker, requestDuePurges } from '../../../src/tenancy/purge.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { bindStore, cancelStoreDelete, transferStore, unbindStore } from '../../../src/tenancy/store.js';
import { cancelTenantDelete, requestDueTenantPurges, requestTenantDelete } from '../../../src/tenancy/tenant-delete.js';
import { closeShared, login, makeAuthEnv, randomPhone } from './helpers.js';

afterAll(closeShared);

/** data-model §6 列出的全部 AuditLog action（从文档读取，新增 action 时这个测试会要求补上对应操作） */
function documentedActions(): string[] {
  const doc = readFileSync(new URL('../../../../specs/001-tenant-auth/data-model.md', import.meta.url), 'utf8');
  const section = doc.slice(doc.indexOf('action 包括：'));
  const block = section.slice(0, section.search(/\n\s*\n/));
  return [...block.matchAll(/`([a-z_]+(?:\.[a-z_]+)+)`/g)].map((m) => m[1] as string);
}

const DAY = 86_400_000;
const PHONE = /1[3-9]\d{9}/;
const pid = () => `PDD-${randomUUID().slice(0, 8)}`;
const MODULES = ['ingest', 'costs', 'profit', 'diagnosis'] as const;

describe('审计覆盖（001 T062、SC-005）', () => {
  it('data-model §6 的每个 action 执行一次对应操作都恰好写入一条 AuditLog，before / after / reason 中没有手机号明文', async () => {
    const env = await makeAuthEnv();
    const { db, redis } = env.deps;
    const sd = { db, redis };
    const covered = new Set<string>();
    const count = (where: Prisma.AuditLogWhereInput) => db.auditLog.count({ where });
    /** 执行 fn 前后，满足条件的审计记录恰好多出一条 */
    const one = async (action: string, where: Prisma.AuditLogWhereInput, fn: () => Promise<unknown>) => {
      const before = await count({ ...where, action });
      await fn();
      expect({ action, added: (await count({ ...where, action })) - before }).toEqual({ action, added: 1 });
      covered.add(action);
    };

    const op = await createOperator(env.deps, `op-${randomUUID().slice(0, 8)}`, 'correct horse battery staple');
    const opId = op.id;

    // 租户 A：注册即创建租户
    let aLogin: Awaited<ReturnType<typeof login>> | null = null;
    const aPhone = randomPhone();
    const tenantCount = await count({ action: 'tenant.create', actorType: 'USER' });
    aLogin = await login(env, aPhone);
    const A = aLogin.activeTenantId ?? '';
    expect(await count({ action: 'tenant.create', tenantId: A })).toBe(1);
    expect(await count({ action: 'tenant.create', actorType: 'USER' })).toBeGreaterThan(tenantCount);
    covered.add('tenant.create');
    const a = () => resolveSessionUser(db, aLogin?.token ?? '');

    // 店铺
    const x = pid();
    let storeId = '';
    await one('store.bind', { tenantId: A }, async () => (storeId = (await bindStore(sd, await a(), { platform: 'PDD', platformStoreId: x, storeName: '店 X' })).storeId));
    await one('store.unbind', { tenantId: A }, async () => unbindStore(sd, await a(), storeId, { deleteData: false }));
    await bindStore(sd, await a(), { platform: 'PDD', platformStoreId: x, storeName: '店 X' });
    await one('store.delete_request', { tenantId: A }, async () => unbindStore(sd, await a(), storeId, { deleteData: true }));
    await one('store.delete_cancel', { tenantId: A }, async () => cancelStoreDelete(sd, await a(), storeId));
    await bindStore(sd, await a(), { platform: 'PDD', platformStoreId: x, storeName: '店 X' });

    const b = await login(env, randomPhone());
    const B = b.activeTenantId ?? '';
    await one('store.transfer', { tenantId: B }, async () => transferStore(sd, await resolveSessionUser(db, b.token), { platform: 'PDD', platformStoreId: x, confirm: true }));
    expect(await count({ action: 'store.transfer', tenantId: A })).toBe(1); // 原租户也有一条

    const y = (await bindStore(sd, await a(), { platform: 'PDD', platformStoreId: pid(), storeName: '店 Y' })).storeId;
    await unbindStore(sd, await a(), y, { deleteData: true }, new Date(Date.now() - 31 * DAY));
    await requestDuePurges(db, redis);
    const acker = new DbPurgeAcker(db);
    await one('store.purged', { tenantId: A, targetId: y }, async () => {
      for (const m of MODULES) await acker.purgeAck(A, y, m);
    });

    // 成员
    const p2 = randomPhone();
    await one('member.invite', { tenantId: A }, async () => invite(env.deps, await a(), { phone: p2, role: 'ADMIN' }));
    const u2 = await login(env, p2);
    await one('member.role_change', { tenantId: A }, async () => changeRole(env.deps, await a(), u2.user.id, { role: 'VIEWER' }));
    await changeRole(env.deps, await a(), u2.user.id, { role: 'ADMIN' });
    const p3 = randomPhone();
    await invite(env.deps, await a(), { phone: p3, role: 'VIEWER' });
    const u3 = await login(env, p3);
    await one('member.remove', { tenantId: A }, async () => removeMember(env.deps, await a(), u3.user.id));

    // 运营方
    await one('plan.set', { tenantId: A }, () => setPlan(db, opId, A, { planCode: 'PAID_2', reason: '已付款' }));
    await one('login_link.issue', { actorId: opId }, () => issueLoginLink({ ...env.deps, cfg: { ...env.deps.cfg, oneTimeLinkEnabled: true } }, opId, { phone: randomPhone(), consentConfirmed: true }));
    const active = (await bindStore(sd, await a(), { platform: 'PDD', platformStoreId: pid(), storeName: '店 Z' })).storeId;
    const queue = { add: () => Promise.resolve() };
    await one('operator.reparse', { tenantId: A, targetId: active }, () =>
      requestReparse({ db, queue, stores: new DbStoreBindingLookup(db) }, opId, { storeId: active, kind: 'ORDER', from: '2026-09-01', to: '2026-09-30', reason: '列名修正' }),
    );
    await one('user.disable', { actorId: opId, targetId: u3.user.id }, () => setUserStatus(db, opId, u3.user.id, false, { reason: '违规' }));
    await one('user.enable', { actorId: opId, targetId: u3.user.id }, () => setUserStatus(db, opId, u3.user.id, true, { reason: '申诉通过' }));

    // 008 平台配置（tenantId 为空）。模型配置是全局的：写完即删除，恢复「使用环境变量」
    const llmVersion = (await db.platformConfig.findUnique({ where: { key: 'llm' } }))?.version ?? 0;
    await one('platform.llm.update', { actorId: opId, tenantId: null }, () =>
      createProvider({ db, redis, secretKey: Buffer.alloc(32, 8).toString('base64'), envSummary: [] }, opId, { name: `审计-${randomUUID().slice(0, 6)}`, baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-audit-coverage-0000', expectedVersion: llmVersion, reason: '接入' }),
    );
    const fakeLlm = { providerFactory: () => ({ name: 'fake', complete: () => Promise.resolve({ text: '{"ok":true}', usage: { inputTokens: 1, outputTokens: 1 } }) }) };
    await one('platform.llm.test', { actorId: opId, tenantId: null }, () =>
      testConnection({ db, redis, secretKey: Buffer.alloc(32, 8).toString('base64'), envSummary: [], ...fakeLlm }, opId, { draft: { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-audit-coverage-0000' } }),
    );
    if (llmVersion === 0) {
      await db.llmProvider.deleteMany({});
      await db.platformConfig.deleteMany({ where: { key: 'llm' } });
    }
    const plans = await listPlans(db);
    const paid1 = plans.items.find((p) => p.code === 'PAID_1');
    await one('platform.plan.update', { actorId: opId, tenantId: null, targetId: 'PAID_1' }, () => updatePlan({ db, redis }, opId, 'PAID_1', { name: paid1?.name, limits: paid1?.limits, expectedVersion: plans.version, reason: '核对额度' }));

    // 注销租户与撤销，然后转让所有权
    await one('tenant.delete_request', { tenantId: A }, async () => requestTenantDelete(db, await a()));
    await one('tenant.delete_cancel', { tenantId: A }, async () => cancelTenantDelete(db, { scope: { tenantId: A }, userId: aLogin?.user.id ?? '', role: 'OWNER' }));
    await one('owner.transfer', { tenantId: A }, async () => {
      const t = await requestOwnershipTransfer(env.deps, await a(), { toUserId: u2.user.id });
      await acceptOwnershipTransfer(env.deps, await resolveSessionUser(db, u2.token), t.id);
    });

    // 租户 C：到期清除
    const c = await login(env, randomPhone());
    const C = c.activeTenantId ?? '';
    await requestTenantDelete(db, await resolveSessionUser(db, c.token), new Date(Date.now() - 31 * DAY));
    await requestDueTenantPurges(db);
    await one('tenant.purged', { tenantId: C }, async () => {
      for (const m of MODULES) await acker.purgeAck(C, null, m);
    });

    expect([...covered].sort()).toEqual([...documentedActions()].sort());

    const rows = await db.auditLog.findMany({ where: { OR: [{ tenantId: { in: [A, B, C] } }, { actorId: opId }] } });
    expect(rows.length).toBeGreaterThan(20);
    const leaked = rows.filter((r) => PHONE.test(JSON.stringify([r.before, r.after, r.reason]))).map((r) => r.action);
    expect(leaked).toEqual([]);
  });
});
