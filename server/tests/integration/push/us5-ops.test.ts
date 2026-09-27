import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { registerOpsSink } from '../../../src/push/ops-sink.js';
import { alert, clearAlertSinksForTest, flushAlertWindows, type OpsAlert } from '../../../src/shared/alert.js';
import { setLogSink } from '../../../src/shared/log.js';
import { closeShared } from '../auth/helpers.js';
import { sharedClients } from '../ingest/helpers.js';
import { MockWeCom } from '../../mocks/wecom.js';

afterAll(closeShared);
afterEach(() => clearAlertSinksForTest());

const OPS = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=0a0b0c0d-1111-2222-3333-444455556666';

describe('运营告警推送（007 US5）', () => {
  it('场景 1、2：报表格式变化告警带报表类型、缺失字段；30 分钟内同一告警 10 次只发一条，窗口结束补发「累计 10 次」；首次发生立即送达', async () => {
    const { redis } = sharedClients();
    const wecom = new MockWeCom();
    registerOpsSink(OPS, wecom.fetch);
    const code = `FORMAT_MISMATCH_${randomUUID().slice(0, 6)}`;
    const t0 = new Date();
    for (let i = 0; i < 10; i++) await alert(redis, { code, tenantId: 't1', storeId: 's1', kind: 'ORDER', details: { missing: ['订单号', '商家编码'], count: 3 } }, t0);
    const mine = () => wecom.received.filter((m) => m.content.includes(code));
    expect(mine()).toHaveLength(1);
    expect(mine()[0]?.content.split('\n').slice(0, 2)).toEqual([`**[${code}] ORDER**`, '字段：订单号、商家编码｜受影响店铺 1 家｜累计 1 次']);
    await flushAlertWindows(redis, new Date(t0.getTime() + 31 * 60_000));
    expect(mine()).toHaveLength(2);
    expect(mine()[1]?.content).toContain('累计 10 次');
    // 不带租户、店铺标识
    expect(mine().map((m) => m.content).join('\n')).not.toMatch(/t1|s1/);
  });

  it('场景 3：没有配置运营群时只写日志，业务流程不受影响；运营群地址不出现在日志中', async () => {
    const { redis } = sharedClients();
    expect(registerOpsSink(null)).toBe(false);
    const lines: string[] = [];
    const restore = setLogSink((l) => lines.push(l));
    try {
      const failing = new MockWeCom(['http500']);
      registerOpsSink(OPS, failing.fetch);
      const r = await alert(redis, { code: `X_${randomUUID().slice(0, 6)}`, details: { fields: ['a'] } });
      expect(r.sent).toBe(true);
      expect(lines.join('\n')).not.toContain('0a0b0c0d-1111');
    } finally {
      restore();
    }
  });

  it('OpsAlert 类型不允许携带金额等经营数据字段', () => {
    const ok: OpsAlert = { code: 'C', storeCount: 1, count: 1, firstAt: '', lastAt: '' };
    // @ts-expect-error 金额字段不在 OpsAlert 中
    const bad: OpsAlert = { ...ok, amount: '100.00' };
    expect(bad.code).toBe('C');
  });
});
