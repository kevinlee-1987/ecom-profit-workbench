import { describe, expect, it } from 'vitest';
import { SecretBox } from '../../../src/shared/secret-box.js';

const box = new SecretBox(Buffer.alloc(32, 3).toString('base64'));

describe('密钥加密（007 T005）', () => {
  it('往返一致；同一明文两次加密结果不同', () => {
    const s = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1a2b3c4d-0000-1111-2222-333344449f0e';
    const a = box.seal(s);
    expect(box.open(a)).toBe(s);
    expect(box.seal(s).equals(a)).toBe(false);
  });

  it('篡改任一字节都解密失败；密钥长度不对拒绝', () => {
    const a = box.seal('secret');
    for (let i = 0; i < a.length; i++) {
      const b = Buffer.from(a);
      b[i] = (b[i] as number) ^ 1;
      expect(() => box.open(b)).toThrow();
    }
    expect(() => new SecretBox(Buffer.alloc(16).toString('base64'))).toThrow();
  });
});
