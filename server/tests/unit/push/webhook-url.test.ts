import { describe, expect, it } from 'vitest';
import { createPushDeps } from '../../../src/push/factory.js';
import { maskWebhook, parseWebhookUrl, redactSecrets, sendToWebhook } from '../../../src/push/webhook.js';

const KEY = '1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b9f0e';
const GOOD = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY}`;

describe('Webhook 地址校验与脱敏（007 T006）', () => {
  it('只接受企业微信群机器人地址（key 为 36 位 UUID，大小写均可）', () => {
    expect(parseWebhookUrl(GOOD)).toEqual({ url: GOOD, key: KEY });
    expect(parseWebhookUrl(`  https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${KEY.toUpperCase()}  `)).not.toBeNull();
  });

  it('拒绝 http、其他主机、端口、其他路径、多余参数、用户名密码、错误的 key', () => {
    for (const bad of [
      GOOD.replace('https', 'http'),
      GOOD.replace('qyapi.weixin.qq.com', 'qyapi.weixin.qq.com.evil.com'),
      GOOD.replace('qyapi.weixin.qq.com', 'qyapi.weixin.qq.com:8443'),
      GOOD.replace('/cgi-bin/webhook/send', '/cgi-bin/webhook/other'),
      `${GOOD}&debug=1`,
      `${GOOD}#x`,
      GOOD.replace('https://', 'https://user:pass@'),
      GOOD.slice(0, -1),
      `${GOOD.slice(0, -1)}g`,
      'https://evil.com/?u=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=' + KEY,
    ]) {
      expect({ bad, r: parseWebhookUrl(bad) }).toEqual({ bad, r: null });
    }
  });

  it('脱敏为 …key=1a2b****9f0e；redactSecrets 去掉查询串和 key', () => {
    expect(maskWebhook(GOOD)).toBe('…key=1a2b****9f0e');
    const r = redactSecrets(`POST ${GOOD} failed; key ${KEY}`);
    expect(r).not.toContain(KEY);
    expect(r).toContain('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?***');
  });

  it('发送：HTTP 200 但 errcode ≠ 0 视为失败；Webhook 无效不重试；限流可重试；错误信息不含地址', async () => {
    const reply = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    expect(await sendToWebhook(GOOD, 'x', { fetchImpl: reply(200, { errcode: 0 }) })).toEqual({ ok: true });
    expect(await sendToWebhook(GOOD, 'x', { fetchImpl: reply(200, { errcode: 93000, errmsg: 'invalid webhook url' }) })).toMatchObject({ ok: false, retryable: false });
    expect(await sendToWebhook(GOOD, 'x', { fetchImpl: reply(200, { errcode: 45009 }) })).toMatchObject({ ok: false, retryable: true, rateLimited: true });
    const e = await sendToWebhook(GOOD, 'x', { fetchImpl: reply(500, {}) });
    expect(e).toMatchObject({ ok: false, retryable: true });
    const thrown = await sendToWebhook(GOOD, 'x', { fetchImpl: (async () => { throw new Error(`connect failed ${GOOD}`); }) as typeof fetch });
    expect(JSON.stringify(thrown)).not.toContain(KEY);
  });
});

describe('企业微信 mock 开关（e2e 用，WECOM_MOCK_URL）', () => {
  it('生产环境设置了 WECOM_MOCK_URL 直接报错', () => {
    expect(() => createPushDeps({ db: null as never, redis: null as never }, { NODE_ENV: 'production', WECOM_MOCK_URL: 'http://127.0.0.1:3199' })).toThrow('生产环境不允许设置 WECOM_MOCK_URL');
  });
});
