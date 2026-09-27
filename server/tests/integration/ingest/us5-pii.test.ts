import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { processBatch } from '../../../src/ingest/jobs/process.js';
import { getBatch } from '../../../src/ingest/services/status.service.js';
import { handleUpload } from '../../../src/ingest/services/upload.service.js';
import { setLogSink } from '../../../src/shared/log.js';
import { storePrefix } from '../../../src/shared/storage.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared, fields, file, makeEnv, type TestEnv } from './helpers.js';

afterAll(closeShared);

const FIX = join(import.meta.dirname, '../../fixtures/ingest/pii');
/** fixtures 中的敏感原文：任何日志、失败详情里都不能出现 */
const SECRETS = ['13900001111', '139****1111', '测试人', '测试路', '到了打', '小区适用'];

let lines: string[] = [];
let restore: () => void = () => undefined;
beforeEach(() => {
  lines = [];
  restore = setLogSink((l) => lines.push(l));
});
afterEach(() => restore());

async function run(env: TestEnv, name: string) {
  const scope = tenantScope(env.tenantId);
  const r = await handleUpload(env.deps, scope, fields(env), file(await readFile(join(FIX, name)), name));
  const status = await processBatch(env.deps, { tenantId: env.tenantId, storeId: env.storeId, batchId: r.batchId });
  return { status, batchId: r.batchId, view: await getBatch(env.deps, scope, r.batchId) };
}

async function expectNothingStored(env: TestEnv, batchId: string) {
  const scope = tenantScope(env.tenantId);
  expect(await env.deps.storage.listKeys(scope, storePrefix(scope, env.storeId))).toEqual([]);
  expect(await env.deps.incoming.exists(scope, env.storeId, batchId)).toBe(false);
  expect(env.published).toEqual([]);
}

function expectNoSecretsLogged() {
  const all = lines.join('\n');
  for (const s of SECRETS) expect(all).not.toContain(s);
}

describe('拒收含买家个人信息的上传（003 US5）', () => {
  it('US5-1：含收货人、手机号、详细地址列 → 拒收；失败详情只有列名和规则名；有告警；卖家文案正确', async () => {
    const env = await makeEnv();
    const { status, batchId, view } = await run(env, 'with-receiver-cols.csv');
    expect(status).toBe('REJECTED_PII');
    expect(view.failure).toEqual({ code: 'PII_DETECTED', details: { columns: ['手机号', '收货人', '详细地址'], rules: ['address', 'bannedHeader', 'phone'] } });
    expect(view.sellerMessage).toBe('上传包含买家个人信息，已拒收，请更新插件');
    await expectNothingStored(env, batchId);
    expect(lines.some((l) => l.includes('"code":"PII_DETECTED"') && l.includes(env.storeId))).toBe(true);
    expectNoSecretsLogged();
  });

  it('US5-2：备注里的手机号、脱敏手机号 → 拒收，不留任何文件', async () => {
    for (const [name, rule] of [['phone-in-remark.csv', 'phone'], ['masked-phone.csv', 'maskedPhone']] as const) {
      const env = await makeEnv();
      const { status, batchId, view } = await run(env, name);
      expect(status).toBe('REJECTED_PII');
      expect(view.failure).toEqual({ code: 'PII_DETECTED', details: { columns: ['备注'], rules: [rule] } });
      await expectNothingStored(env, batchId);
    }
    expectNoSecretsLogged();
  });

  it('title-with-road.csv：记录当前 address 规则的误报情况，作为 M0 调整规则的依据【M0 校准】', async () => {
    const env = await makeEnv();
    const { status, view } = await run(env, 'title-with-road.csv');
    // 当前规则：「城市通勤 小区适用 路由器」同时出现 市/区/路，被判为地址 → 拒收（已知误报）。
    // M0 用真实商品标题测误报率后调整规则，届时把这里的期望改为 SUCCEEDED。
    expect(status).toBe('REJECTED_PII');
    expect(view.failure).toEqual({ code: 'PII_DETECTED', details: { columns: ['备注'], rules: ['address'] } });
    expectNoSecretsLogged();
  });
});
