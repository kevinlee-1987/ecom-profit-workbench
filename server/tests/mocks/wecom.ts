/**
 * 本地 mock 企业微信（007 T002）：记录收到的消息（含原始字节长度）；按脚本依次返回
 * {errcode: 0}、{errcode: 93000}（Webhook 无效）、{errcode: 45009}（频率超限）、HTTP 500、超时。脚本用完后一直返回成功。
 */
export type WeComReply = 'ok' | 'invalid' | 'rate' | 'http500' | 'timeout';

export class MockWeCom {
  readonly received: Array<{ url: string; content: string; bytes: number }> = [];
  private readonly script: WeComReply[];

  constructor(script: WeComReply[] = []) {
    this.script = [...script];
  }

  queue(...r: WeComReply[]): void {
    this.script.push(...r);
  }

  readonly fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { markdown?: { content: string } };
    const content = body.markdown?.content ?? '';
    const reply = this.script.shift() ?? 'ok';
    if (reply === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    this.received.push({ url, content, bytes: Buffer.byteLength(content, 'utf8') });
    if (reply === 'http500') return new Response('oops', { status: 500 });
    const errcode = { ok: 0, invalid: 93000, rate: 45009 }[reply];
    return new Response(JSON.stringify({ errcode, errmsg: reply }), { status: 200 });
  }) as unknown as typeof fetch;
}
