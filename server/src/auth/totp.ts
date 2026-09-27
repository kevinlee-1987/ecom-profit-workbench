import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { base32, base32Decode } from './tokens.js';

/**
 * TOTP（RFC 6238，HMAC-SHA1、30 秒、6 位），用于运营方二次验证（001 FR-026）。
 * 校验时允许前后各一个时间窗，抵消手机时钟误差。
 */
const STEP_SEC = 30;
const DIGITS = 6;

export function generateTotpSecret(): string {
  return base32(randomBytes(20));
}

export function hotp(secret: Buffer, counter: number, digits = DIGITS): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(buf).digest();
  const offset = (h[h.length - 1] ?? 0) & 0x0f;
  const bin = (((h[offset] ?? 0) & 0x7f) << 24) | ((h[offset + 1] ?? 0) << 16) | ((h[offset + 2] ?? 0) << 8) | (h[offset + 3] ?? 0);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export function totp(secretBase32: string, now: Date = new Date()): string {
  return hotp(base32Decode(secretBase32), Math.floor(now.getTime() / 1000 / STEP_SEC));
}

export function verifyTotp(secretBase32: string, code: string, now: Date = new Date()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const secret = base32Decode(secretBase32);
  const counter = Math.floor(now.getTime() / 1000 / STEP_SEC);
  for (const c of [counter - 1, counter, counter + 1]) {
    const a = Buffer.from(hotp(secret, c));
    const b = Buffer.from(code);
    if (timingSafeEqual(a, b)) return true;
  }
  return false;
}

/** 认证器 App 扫码用的 otpauth 地址 */
export function otpauthUri(secretBase32: string, account: string, issuer = '利润工作台运营后台'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
