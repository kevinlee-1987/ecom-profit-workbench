import { describe, expect, it } from 'vitest';
import { hotp, totp, verifyTotp } from '../../../src/auth/totp.js';
import { base32 } from '../../../src/auth/tokens.js';

// RFC 6238 附录 B 的 SHA1 测试向量（8 位），种子为 ASCII "12345678901234567890"
const SEED = Buffer.from('12345678901234567890');

describe('TOTP（RFC 6238）', () => {
  it('与 RFC 测试向量一致', () => {
    const cases: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
    ];
    for (const [t, expected] of cases) expect(hotp(SEED, Math.floor(t / 30), 8), String(t)).toBe(expected);
  });

  it('6 位校验允许前后各一个时间窗，更远的拒绝；格式不对直接拒绝', () => {
    const secret = base32(SEED);
    const now = new Date(1_700_000_000_000);
    const code = totp(secret, now);
    expect(verifyTotp(secret, code, now)).toBe(true);
    expect(verifyTotp(secret, code, new Date(now.getTime() + 30_000))).toBe(true);
    expect(verifyTotp(secret, code, new Date(now.getTime() + 90_000))).toBe(false);
    expect(verifyTotp(secret, '12345', now)).toBe(false);
  });
});
