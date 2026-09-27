import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordCollectError, recordSyncRound, syncSuccessRate } from '../../../src/ingest/services/collect-errors.service.js';
import { getExtensionConfig } from '../../../src/ingest/services/extension-config.service.js';
import { savePromoRealtime } from '../../../src/ingest/services/promo-realtime.service.js';
import { setLogSink } from '../../../src/shared/log.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

let alerts: Array<{ code: string; storeId?: string; tenantId?: string }> = [];
let restore: () => void = () => undefined;
beforeEach(() => {
  alerts = [];
  restore = setLogSink((l) => {
    const o = JSON.parse(l) as { msg: string; code: string; storeId?: string; tenantId?: string };
    if (o.msg === 'alert') alerts.push(o);
  });
});
afterEach(() => restore());

const snap = (env: TestEnv, capturedAt: string, spend: string, over: Record<string, unknown> = {}) => ({
  storeId: env.storeId,
  platformStoreId: env.platformStoreId,
  capturedAt,
  date: '2026-09-23',
  plans: [{ planId: 'PL1', planName: '计划一', planType: 'SEARCH', spend, gmv: '100.00' }],
  ...over,
});

describe('插件配套接口（003 Phase 10）', () => {
  it('远程配置：默认值与环境变量覆盖；非法配置报错', () => {
    expect(getExtensionConfig({})).toEqual({
      minVersion: '0.0.0',
      disabledKinds: [],
      intervals: { regularMinMinutes: 120, regularMaxMinutes: 240, promoMinutes: 60, realtimeMinutes: 15 },
    });
    expect(
      getExtensionConfig({ EXTENSION_MIN_VERSION: '0.3.0', EXTENSION_DISABLED_KINDS: 'PROMO:SCENE, BILL', EXTENSION_INTERVALS_JSON: '{"promoMinutes":90}' }),
    ).toMatchObject({ minVersion: '0.3.0', disabledKinds: ['PROMO:SCENE', 'BILL'], intervals: { promoMinutes: 90, realtimeMinutes: 15 } });
    expect(() => getExtensionConfig({ EXTENSION_DISABLED_KINDS: 'SOMETHING' })).toThrow();
    expect(() => getExtensionConfig({ EXTENSION_INTERVALS_JSON: '{"promoMinutes":1}' })).toThrow();
  });

  it('实时推广快照：写入；capturedAt 更早的不覆盖，更新的覆盖；不发事件', async () => {
    const env = await makeEnv();
    const scope = tenantScope(env.tenantId);
    await savePromoRealtime(env.deps, scope, snap(env, '2026-09-23T10:15:00+08:00', '12.30'));
    await savePromoRealtime(env.deps, scope, snap(env, '2026-09-23T10:00:00+08:00', '99.00'));
    let rows = await env.deps.db.promoRealtimeSnapshot.findMany({ where: { tenantId: env.tenantId } });
    expect(rows.map((r) => r.spend.toFixed(2))).toEqual(['12.30']);
    await savePromoRealtime(env.deps, scope, snap(env, '2026-09-23T10:30:00+08:00', '15.00'));
    rows = await env.deps.db.promoRealtimeSnapshot.findMany({ where: { tenantId: env.tenantId } });
    expect(rows.map((r) => [r.spend.toFixed(2), r.capturedAt.toISOString()])).toEqual([['15.00', '2026-09-23T02:30:00.000Z']]);
    expect(env.published).toEqual([]);
  });

  it('实时推广快照：店铺不一致 409；其他租户的店铺 404（不会写入对方）；金额不合法 400', async () => {
    const a = await makeEnv();
    const b = await makeEnv();
    await expect(savePromoRealtime(a.deps, tenantScope(a.tenantId), snap(a, '2026-09-23T10:15:00+08:00', '1', { platformStoreId: 'X' }))).rejects.toMatchObject({ status: 409 });
    await expect(savePromoRealtime(b.deps, tenantScope(b.tenantId), snap(a, '2026-09-23T10:15:00+08:00', '1'))).rejects.toMatchObject({ status: 404 });
    await expect(savePromoRealtime(a.deps, tenantScope(a.tenantId), snap(a, '2026-09-23T10:15:00+08:00', '一百'))).rejects.toMatchObject({ status: 400 });
    expect(await a.deps.db.promoRealtimeSnapshot.count({ where: { tenantId: a.tenantId } })).toBe(0);
  });

  it('采集错误：不合法的 pageMarker 被丢弃；同一小时同一错误合并计数；告警合并为一条', async () => {
    const env = await makeEnv();
    const scope = tenantScope(env.tenantId);
    const base = { storeId: env.storeId, kind: 'ORDER', step: 'EXPORT_REQUESTED', code: 'ENTRY_CHANGED', pluginVersion: '0.3.0', adapterVersion: 'pdd-1', pageMarker: '/mms/api/export' };
    const now = new Date('2026-09-23T02:10:00Z');
    expect(await recordCollectError(env.deps, scope, { ...base, pageMarker: '订单 13900001111' }, now)).toEqual({ accepted: false });
    expect(await recordCollectError(env.deps, scope, { ...base, pageMarker: 'x'.repeat(201) }, now)).toEqual({ accepted: false });
    for (let i = 0; i < 3; i++) expect(await recordCollectError(env.deps, scope, base, new Date(now.getTime() + i * 60_000))).toEqual({ accepted: true });
    await recordCollectError(env.deps, scope, base, new Date('2026-09-23T03:05:00Z')); // 下一个小时
    const rows = await env.deps.db.extensionErrorReport.findMany({ where: { tenantId: env.tenantId }, orderBy: { windowStart: 'asc' } });
    expect(rows.map((r) => r.count)).toEqual([3, 1]);
    expect(alerts.filter((a) => a.code === 'COLLECT_FAILED' && a.tenantId === env.tenantId)).toHaveLength(1);
    await expect(recordCollectError(env.deps, scope, { ...base, code: 'MADE_UP' }, now)).rejects.toMatchObject({ status: 400 });
  });

  it('同步轮次：同一 roundId 重复上报只保留一条；成功率 = DONE ÷ (全部 − SKIPPED_LOGIN)；其他租户的店铺 404', async () => {
    const env = await makeEnv();
    const scope = tenantScope(env.tenantId);
    const round = {
      storeId: env.storeId,
      roundId: 'r1',
      purpose: 'REGULAR',
      pluginVersion: '0.3.0',
      startedAt: '2026-09-23T10:00:00+08:00',
      finishedAt: '2026-09-23T10:12:00+08:00',
      items: [
        { kind: 'ORDER', outcome: 'DONE' },
        { kind: 'BILL', subKind: 'FUND_DETAIL', outcome: 'FAILED', code: 'EXPORT_TIMEOUT' },
      ],
    };
    await recordSyncRound(env.deps, scope, round);
    await recordSyncRound(env.deps, scope, { ...round, items: [...round.items, { kind: 'PROMO', subKind: 'SEARCH', outcome: 'DONE' }, { kind: 'PRODUCT', outcome: 'SKIPPED_LOGIN', code: 'LOGIN_EXPIRED' }] });
    expect(await env.deps.db.syncRoundSummary.count({ where: { tenantId: env.tenantId } })).toBe(1);
    expect(await syncSuccessRate(env.deps.db, { storeId: env.storeId, from: new Date('2026-09-23T00:00:00Z'), to: new Date('2026-09-24T00:00:00Z') })).toEqual({
      done: 2,
      counted: 3,
      rate: 2 / 3,
    });
    await expect(recordSyncRound(env.deps, scope, { ...round, items: [{ kind: 'ORDER', outcome: 'WHATEVER' }] })).rejects.toMatchObject({ status: 400 });
    const other = await makeEnv();
    await expect(recordSyncRound(other.deps, tenantScope(other.tenantId), round)).rejects.toMatchObject({ status: 404 });
  });
});
