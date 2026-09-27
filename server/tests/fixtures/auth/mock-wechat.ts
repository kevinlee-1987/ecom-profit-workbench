import type { WechatOAuthClient } from '../../../src/auth/wechat.js';

/** 微信授权码 → unionid 的替身：测试里先 `issue(unionid)` 拿到一个授权码，再走回调 */
export class MockWechatClient implements WechatOAuthClient {
  private readonly codes = new Map<string, string>();
  private seq = 0;

  issue(unionid: string): string {
    const code = `code-${++this.seq}-${unionid}`;
    this.codes.set(code, unionid);
    return code;
  }

  exchangeCode(code: string): Promise<{ unionid: string }> {
    const unionid = this.codes.get(code);
    this.codes.delete(code);
    if (!unionid) return Promise.reject(new Error('invalid code'));
    return Promise.resolve({ unionid });
  }
}
