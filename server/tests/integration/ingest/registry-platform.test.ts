import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import * as batches from '../../../src/ingest/repo/batch.repo.js';
import { ReportRegistry } from '../../../src/ingest/registry.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { platform, registerTestPlatform } from '../../../src/platforms/index.js';
import { setLogSink } from '../../../src/shared/log.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { TEST_SPEC } from '../../fixtures/ingest/test-spec.js';
import { closeShared, csv, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

// 测试平台：两种店铺类型 A、B，报表子类与拼多多相同
registerTestPlatform({ ...platform('PDD'), platform: 'TESTPF', label: '测试平台', shopTypes: [{ value: 'A', label: '甲' }, { value: 'B', label: '乙' }] });

/** 测试平台的订单报表：金额列叫「成交金额」；店铺类型 B 的报表金额列叫「实付」 */
const TESTPF_SPEC = { ...TEST_SPEC, platform: 'TESTPF', ruleVersion: 'testpf.order@1', requiredColumns: TEST_SPEC.requiredColumns.map((c) => (c.field === 'amount' ? { ...c, aliases: ['成交金额'] } : c)) };
const TESTPF_B_SPEC = { ...TESTPF_SPEC, ruleVersion: 'testpf-b.order@1', requiredColumns: TEST_SPEC.requiredColumns.map((c) => (c.field === 'amount' ? { ...c, aliases: ['实付'] } : c)) };

let alerts: Array<{ code: string; storeId?: string; details?: string }> = [];
let restore: () => void = () => undefined;
beforeEach(() => {
  alerts = [];
  restore = setLogSink((line) => {
    const o = JSON.parse(line) as { msg: string; code: string; storeId?: string; details?: string };
    if (o.msg === 'alert') alerts.push(o);
  });
});
afterEach(() => restore());

/** 在 env 里加一家测试平台的店 */
function addStore(env: TestEnv, shopType: string): { storeId: string; platformStoreId: string } {
  const s = { storeId: `s${randomUUID().replaceAll('-', '').slice(0, 12)}`, platformStoreId: `T${Math.floor(Math.random() * 1e8)}` };
  env.stores.add({ ...s, tenantId: env.tenantId, platform: 'TESTPF', shopType, status: 'ACTIVE', syncEnabled: true });
  return s;
}

async function upload(env: TestEnv, store: { storeId: string; platformStoreId: string }, header: string, storeCode: string) {
  const body = Buffer.from([header, `A1,P1,10.00,1,2026-09-19 10:00:00,,${storeCode}`].join('\n'), 'utf8');
  const r = await handleUpload(env.deps, tenantScope(env.tenantId), fields(env, store), file(body));
  const status = await processBatch(env.deps, { tenantId: env.tenantId, storeId: store.storeId, batchId: r.batchId });
  return { status, batch: await batches.get(env.deps.db, tenantScope(env.tenantId), r.batchId) };
}

const PDD_HEADER = '订单编号,商品编号,金额(元),数量,下单时间,备注,店铺编号';
const TESTPF_HEADER = '订单编号,商品编号,成交金额,数量,下单时间,备注,店铺编号';
const TESTPF_B_HEADER = '订单编号,商品编号,实付,数量,下单时间,备注,店铺编号';

/** 009 T007：报表规格按平台（和店铺类型）注册，互不覆盖 */
describe('报表规格按平台注册', () => {
  it('查找顺序：平台 + 店铺类型 → 平台；其他平台的规格不会被用到', () => {
    const r = new ReportRegistry();
    r.registerSpec(TEST_SPEC);
    r.registerSpec(TESTPF_SPEC);
    r.registerSpec(TESTPF_B_SPEC, 'B');
    expect(r.spec('PDD', 'ORDER', null)?.ruleVersion).toBe(TEST_SPEC.ruleVersion);
    expect(r.spec('TESTPF', 'ORDER', null, 'A')?.ruleVersion).toBe('testpf.order@1');
    expect(r.spec('TESTPF', 'ORDER', null, 'B')?.ruleVersion).toBe('testpf-b.order@1');
    expect(r.spec('TAOBAO', 'ORDER', null, 'TMALL')).toBeNull();
  });

  it('两个平台的订单规格同时存在，批次各自用各自平台（和店铺类型）的规格解析；批次记下平台和店铺类型', async () => {
    const env = await makeEnv();
    env.deps.registry.registerSpec(TESTPF_SPEC);
    env.deps.registry.registerSpec(TESTPF_B_SPEC, 'B');
    const a = addStore(env, 'A');
    const b = addStore(env, 'B');

    const pdd = await upload(env, { storeId: env.storeId, platformStoreId: env.platformStoreId }, PDD_HEADER, env.platformStoreId);
    expect(pdd.status).toBe('SUCCEEDED');
    expect(pdd.batch).toMatchObject({ platform: 'PDD', shopType: null, ruleVersion: TEST_SPEC.ruleVersion });

    const onA = await upload(env, a, TESTPF_HEADER, a.platformStoreId);
    expect(onA.status).toBe('SUCCEEDED');
    expect(onA.batch).toMatchObject({ platform: 'TESTPF', shopType: 'A', ruleVersion: 'testpf.order@1' });

    const onB = await upload(env, b, TESTPF_B_HEADER, b.platformStoreId);
    expect(onB.status).toBe('SUCCEEDED');
    expect(onB.batch).toMatchObject({ shopType: 'B', ruleVersion: 'testpf-b.order@1' });

    // 拼多多格式的文件传到测试平台的店：找不到「成交金额」列 → 格式不符，告警带上平台和店铺类型（FR-020）
    const wrong = await upload(env, a, PDD_HEADER, a.platformStoreId);
    expect(wrong.status).toBe('FORMAT_MISMATCH');
    expect(JSON.parse(alerts.find((x) => x.storeId === a.storeId && x.code === 'MISSING_COLUMNS')?.details ?? '{}')).toMatchObject({ platform: 'TESTPF', shopType: 'A' });
  });

  it('子类按店铺所在平台校验：淘宝在 M0 前没有子类', async () => {
    const env = await makeEnv();
    const tb = { storeId: `s${randomUUID().replaceAll('-', '').slice(0, 12)}`, platformStoreId: 'TB1' };
    env.stores.add({ ...tb, tenantId: env.tenantId, platform: 'TAOBAO', shopType: 'TMALL', status: 'ACTIVE', syncEnabled: true });
    await expect(handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { ...tb, kind: 'PROMO', subKind: 'SEARCH' }), file(csv([])))).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
    // 拼多多的推广报表仍然必须带子类
    await expect(handleUpload(env.deps, tenantScope(env.tenantId), fields(env, { kind: 'PROMO' }), file(csv([])))).rejects.toMatchObject({ status: 400, code: 'VALIDATION' });
  });
});
