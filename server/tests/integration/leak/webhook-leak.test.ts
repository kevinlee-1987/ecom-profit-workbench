import { afterAll, describe, expect, it } from 'vitest';
import type { PushDeps } from '../../../src/push/deps.js';
import { sendPushMessage } from '../../../src/push/jobs/push-send.js';
import { registerOpsSink } from '../../../src/push/ops-sink.js';
import { deleteConfig, getConfig, saveConfig, sendTest } from '../../../src/push/services/config.service.js';
import { enqueuePush } from '../../../src/push/services/enqueue.service.js';
import { alert, clearAlertSinksForTest } from '../../../src/shared/alert.js';
import { setLogSink } from '../../../src/shared/log.js';
import { SecretBox } from '../../../src/shared/secret-box.js';
import { tenantScope } from '../../../src/shared/tenant/scope.js';
import { closeShared } from '../auth/helpers.js';
import { makeDashEnv } from '../../fixtures/dashboard/builders.js';
import { MockWeCom } from '../../mocks/wecom.js';

afterAll(closeShared);

const KEY = 'deadbeef-1234-5678-9abc-def012345678';
const URL = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`;
const OPS_KEY = 'cafebabe-1234-5678-9abc-def012345678';

describe('Webhook 地址零泄露（007 T049、SC-006）', () => {
  it('保存、测试、发送成功、各种失败、重试、运营告警：日志、返回值、数据库里的可读字段都不出现完整地址或 key', async () => {
    const env = await makeDashEnv(1);
    const lines: string[] = [];
    const restore = setLogSink((l) => lines.push(l));
    const outputs: unknown[] = [];
    try {
      const wecom = new MockWeCom(['ok', 'ok', 'invalid', 'http500', 'timeout', 'rate', 'ok']);
      const jobs: Array<Record<string, unknown>> = [];
      const deps: PushDeps = {
        db: env.deps.db,
        redis: env.auth.deps.redis,
        box: new SecretBox(Buffer.alloc(32, 9).toString('base64')),
        queue: { add: async (_n, data) => void jobs.push(data) },
        appBaseUrl: 'https://app.example.com',
        fetchImpl: wecom.fetch,
      };
      const scope = tenantScope(env.tenantId);
      outputs.push(await saveConfig(deps, scope, 'u1', { webhookUrl: URL }));
      outputs.push(await saveConfig(deps, scope, 'u1', { webhookUrl: 'not a url' }).catch((e: unknown) => e));
      outputs.push(await sendTest(deps, scope));
      for (let i = 0; i < 5; i++) {
        await enqueuePush(deps, scope, { type: 'DAILY', dedupeKey: `leak:${i}`, content: `消息 ${i}`, switch: 'daily' });
        outputs.push(await sendPushMessage(deps, jobs.at(-1)));
      }
      outputs.push(await getConfig(deps, scope));
      const rows = await env.deps.db.pushMessage.findMany({ where: { tenantId: env.tenantId }, select: { content: true, lastError: true } });
      const cfg = await env.deps.db.pushConfig.findFirstOrThrow({ where: { tenantId: env.tenantId }, select: { webhookMasked: true, lastError: true } });
      outputs.push(rows, cfg);

      clearAlertSinksForTest();
      registerOpsSink(`https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${OPS_KEY}`, new MockWeCom(['http500']).fetch);
      await alert(env.auth.deps.redis, { code: `LEAK_TEST_${Date.now()}` });
      clearAlertSinksForTest();
      await deleteConfig(deps, scope);
    } finally {
      restore();
    }
    const text = [...lines, ...outputs.map((o) => (o instanceof Error ? `${o.message}` : JSON.stringify(o)))].join('\n');
    expect(text.length).toBeGreaterThan(200);
    for (const secret of [KEY, OPS_KEY, URL]) expect({ secret, leaked: text.includes(secret) }).toEqual({ secret, leaked: false });
  });
});
