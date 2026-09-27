import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * 卖家手机号的保护（001 research R14，T006）：AES-256-GCM 加密存储，HMAC-SHA256 用于查找，展示和日志只用脱敏形式。
 */
export class InvalidPhoneError extends Error {
  constructor() {
    super('请输入中国大陆 11 位手机号');
    this.name = 'InvalidPhoneError';
  }
}

/** 只接受中国大陆 11 位手机号，去掉 +86 / 0086 前缀和空格、横线 */
export function normalizePhone(raw: string): string {
  const s = raw.replace(/[\s-]/g, '').replace(/^(\+86|0086)/, '');
  if (!/^1[3-9]\d{9}$/.test(s)) throw new InvalidPhoneError();
  return s;
}

/** 密文格式：base64(iv[12] | tag[16] | ciphertext) */
export function encryptPhone(phone: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(phone, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

export function decryptPhone(enc: string, key: Buffer): string {
  const raw = Buffer.from(enc, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

export function phoneHash(phone: string, hmacKey: string): string {
  return createHmac('sha256', hmacKey).update(phone, 'utf8').digest('hex');
}

export function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

/** 字符串中是否含有手机号明文（审计日志、告警里禁止出现） */
export function containsPhone(s: string): boolean {
  return /(?<!\d)1[3-9]\d{9}(?!\d)/.test(s);
}
