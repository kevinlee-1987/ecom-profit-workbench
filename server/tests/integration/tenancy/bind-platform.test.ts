import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { UserContext } from '../../../src/auth/session-resolver.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { DbStoreBindingLookup } from '../../../src/tenancy/store-lookup.js';
import { approveTransferByOperator, bindStore, listStores, transferStore, unbindStore } from '../../../src/tenancy/store.js';
import { closeShared, login, makeAuthEnv, randomPhone, type AuthEnv } from '../auth/helpers.js';

afterAll(closeShared);

async function owner(env: AuthEnv): Promise<UserContext> {
  const r = await login(env, randomPhone());
  return { scope: tenantScope(r.activeTenantId ?? ''), userId: r.user.id, role: 'OWNER', via: 'session' };
}

const pid = (p = 'TB') => `${p}-${randomUUID().slice(0, 8)}`;
const deps = (env: AuthEnv) => ({ db: env.deps.db, redis: env.deps.redis });

/** 009 US1：绑定淘宝店、天猫店 */
describe('按平台绑定店铺', () => {
  it('淘宝店、天猫店带店铺类型绑定，和拼多多店在一个列表里，显示名按店铺类型', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: pid('PDD'), storeName: '拼多多店' });
    const { storeId: tb } = await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: pid(), storeName: '淘宝店' });
    await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: pid(), storeName: '天猫店' });

    const list = await listStores(env.deps.db, a.scope);
    expect(list.map((s) => [s.name, s.platform, s.shopType, s.platformLabel])).toEqual([
      ['拼多多店', 'PDD', null, '拼多多'],
      ['淘宝店', 'TAOBAO', 'TAOBAO', '淘宝'],
      ['天猫店', 'TAOBAO', 'TMALL', '天猫'],
    ]);
    expect(await new DbStoreBindingLookup(env.deps.db).getBinding(a.scope, tb)).toMatchObject({ platform: 'TAOBAO', shopType: 'TAOBAO' });
    const audit = await env.deps.db.auditLog.findFirst({ where: { tenantId: a.scope.tenantId, action: 'store.bind', targetId: tb } });
    expect(audit?.after).toMatchObject({ platform: 'TAOBAO', shopType: 'TAOBAO' });
  });

  it('不认识的平台、淘宝不带店铺类型、店铺类型不合法、拼多多带店铺类型：都返回 400', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const bad = [
      { platform: 'DOUYIN', platformStoreId: pid(), storeName: 'x' },
      { platform: 'TAOBAO', platformStoreId: pid(), storeName: 'x' },
      { platform: 'TAOBAO', shopType: 'JD', platformStoreId: pid(), storeName: 'x' },
      { platform: 'PDD', shopType: 'TMALL', platformStoreId: pid(), storeName: 'x' },
    ];
    for (const body of bad) await expect(bindStore(deps(env), a, body)).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
  });

  it('同一家店重新绑定时类型变了 → 409 SHOP_TYPE_CHANGED；解绑后重新绑定生成新店，原店历史数据不变', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const x = pid();
    const { storeId: old } = await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: x, storeName: '店 X' });
    await env.deps.db.order.create({
      data: {
        tenantId: a.scope.tenantId,
        storeId: old,
        platform: 'TAOBAO',
        orderNo: 'O1',
        orderedAt: new Date(),
        productId: 'P1',
        skuId: 'K1',
        quantity: 1,
        sellerIncome: '10',
        province: '浙江省',
        rawStatus: '已签收',
        bizDate: new Date('2026-09-20T00:00:00Z'),
        sourceBatchId: 'seed',
        sourceExportedAt: new Date(),
        ruleVersion: 'seed',
      },
    });

    await expect(bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: x, storeName: '店 X' })).rejects.toMatchObject({ status: 409, code: 'SHOP_TYPE_CHANGED' });
    // 同类型重复绑定仍然幂等
    expect(await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: x, storeName: '店 X' })).toEqual({ storeId: old, status: 'BOUND' });

    await unbindStore(deps(env), a, old, { deleteData: false });
    const { storeId: fresh } = await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: x, storeName: '店 X' });
    expect(fresh).not.toBe(old);
    const lookup = new DbStoreBindingLookup(env.deps.db);
    expect(await lookup.getBinding(a.scope, fresh)).toMatchObject({ status: 'ACTIVE', shopType: 'TMALL' });
    expect(await lookup.getBinding(a.scope, old)).toMatchObject({ status: 'UNBOUND', shopType: 'TAOBAO' });
    expect(await env.deps.db.order.count({ where: { tenantId: a.scope.tenantId, storeId: old } })).toBe(1);

    // 同类型解绑后重新绑定：仍然恢复原店
    await unbindStore(deps(env), a, fresh, { deleteData: false });
    expect((await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: x, storeName: '店 X' })).storeId).toBe(fresh);
  });

  it('套餐上限按全部平台合计', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: pid('PDD'), storeName: '拼多多店' });
    await env.deps.db.tenantPlan.create({ data: { tenantId: a.scope.tenantId, planCode: 'FREE', effectiveFrom: new Date(), reason: 'test' } });
    await expect(bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: pid(), storeName: '天猫店' })).rejects.toMatchObject({ status: 403, code: 'PLAN_LIMIT' });
  });

  it('转移：带店铺类型，沿用冷却期；新店用这次识别到的类型（原账号的记录不变）；store.transferred 带平台和店铺类型', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const b = await owner(env);
    const x = pid();
    await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: x, storeName: '天猫店' });
    await expect(bindStore(deps(env), b, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: x, storeName: '天猫店' })).rejects.toMatchObject({ status: 409, code: 'BOUND_TO_OTHER_TENANT' });
    // 店铺在别的账号下时，类型变了也能转移（当前账号没法去解绑别人的店）：新店用这次识别到的类型
    const { storeId } = await transferStore(deps(env), b, { platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: x, confirm: true });
    const lookup = new DbStoreBindingLookup(env.deps.db);
    expect(await lookup.getBinding(b.scope, storeId)).toMatchObject({ platform: 'TAOBAO', shopType: 'TAOBAO', status: 'ACTIVE' });
    expect((await env.deps.db.store.findFirst({ where: { tenantId: a.scope.tenantId, platformStoreId: x } }))?.shopType).toBe('TMALL');
    const ev = await env.deps.db.outboxEvent.findFirst({ where: { tenantId: b.scope.tenantId, type: 'store.transferred' } });
    expect(ev?.payload).toMatchObject({ platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: x });
    // 已经在当前账号下、类型不同：409 SHOP_TYPE_CHANGED
    await expect(transferStore(deps(env), b, { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: x, confirm: true })).rejects.toMatchObject({ status: 409, code: 'SHOP_TYPE_CHANGED' });

    // 冷却期
    await expect(transferStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: x, confirm: true })).rejects.toMatchObject({ code: 'TRANSFER_COOLDOWN' });
    // 运营方批准：沿用原店的店铺类型
    const r = await approveTransferByOperator(deps(env), 'op1', { platform: 'TAOBAO', platformStoreId: x, toTenantId: a.scope.tenantId, reason: '客服核实为本人' });
    expect(await lookup.getBinding(a.scope, r.storeId)).toMatchObject({ shopType: 'TAOBAO' });
  });

  it('两个平台出现相同的店铺 ID 时各是各的店', async () => {
    const env = await makeAuthEnv();
    const a = await owner(env);
    const x = pid('SAME');
    const p = await bindStore(deps(env), a, { platform: 'PDD', platformStoreId: x, storeName: '拼多多店' });
    const t = await bindStore(deps(env), a, { platform: 'TAOBAO', shopType: 'TAOBAO', platformStoreId: x, storeName: '淘宝店' });
    expect(t.storeId).not.toBe(p.storeId);
  });
});
