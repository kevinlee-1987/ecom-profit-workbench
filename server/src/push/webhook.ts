/**
 * 企业微信群机器人 Webhook（007 T006、T033、research R10）。地址本身就是密钥：
 * - 只接受 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<36 位 UUID>`，其他主机、端口、路径、参数、用户名密码一律拒绝（同时防 SSRF）
 * - 显示时只给脱敏地址；错误信息和日志中去掉查询串（redactSecrets）
 */
const KEY = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const WEBHOOK_PREFIX = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=';

export function parseWebhookUrl(input: string): { url: string; key: string } | null {
  const s = input.trim();
  if (!s.startsWith(WEBHOOK_PREFIX)) return null;
  const key = s.slice(WEBHOOK_PREFIX.length);
  if (!KEY.test(key)) return null;
  // 再用 URL 解析确认一遍：主机、端口、路径、参数都与预期完全一致
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'qyapi.weixin.qq.com' || u.port !== '' || u.username || u.password || u.pathname !== '/cgi-bin/webhook/send' || u.hash) return null;
  if ([...u.searchParams.keys()].join(',') !== 'key' || u.searchParams.get('key') !== key) return null;
  return { url: s, key };
}

/** 脱敏：`…key=1a2b****9f0e` */
export function maskWebhook(url: string): string {
  const key = url.slice(url.indexOf('key=') + 4);
  return `…key=${key.slice(0, 4)}****${key.slice(-4)}`;
}

/** 去掉文本中任何 URL 的查询串和疑似 key，用于错误信息和日志 */
export function redactSecrets(text: string): string {
  return text
    .replace(/(https?:\/\/[^\s?"']+)\?[^\s"']*/g, '$1?***')
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, '***');
}

export type SendResult = { ok: true } | { ok: false; retryable: boolean; rateLimited?: boolean; error: string };

/** 企业微信「Webhook 无效」一类的 errcode：不重试 */
const INVALID_WEBHOOK = new Set([93000, 93004, 93008, 40001, 40014, 40058]);
const RATE_LIMITED = new Set([45009, 45033]);

/** 发送一条 markdown 消息。HTTP 200 但 errcode ≠ 0 也算失败；错误信息不含地址 */
export async function sendToWebhook(url: string, markdown: string, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): Promise<SendResult> {
  const f = opts.fetchImpl ?? fetch;
  try {
    const res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgtype: 'markdown', markdown: { content: markdown } }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (!res.ok) return { ok: false, retryable: true, error: `企业微信返回 HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { errcode?: number; errmsg?: string } | null;
    const code = body?.errcode;
    if (code === 0) return { ok: true };
    if (code !== undefined && INVALID_WEBHOOK.has(code)) return { ok: false, retryable: false, error: `Webhook 无效或已被删除（errcode ${code}），请重新配置` };
    if (code !== undefined && RATE_LIMITED.has(code)) return { ok: false, retryable: true, rateLimited: true, error: `发送太频繁（errcode ${code}）` };
    return { ok: false, retryable: true, error: redactSecrets(`企业微信返回错误（errcode ${code ?? '未知'}：${body?.errmsg ?? ''}）`) };
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return { ok: false, retryable: true, error: timeout ? '连接企业微信超时' : '连接企业微信失败' };
  }
}
