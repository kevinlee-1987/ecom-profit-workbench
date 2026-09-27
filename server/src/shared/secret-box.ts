import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * 通用的密钥加密（007 T005、research R10）：AES-256-GCM，每次随机 12 字节 IV。
 * 格式：IV(12) | tag(16) | 密文。与手机号加密（auth/phone-crypto.ts）用不同的密钥。
 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(keyBase64: string) {
    const key = Buffer.from(keyBase64, 'base64');
    if (key.length !== 32) throw new Error('密钥必须是 base64 编码的 32 字节');
    this.key = key;
  }

  seal(plaintext: string): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]);
  }

  open(sealed: Uint8Array): string {
    const b = Buffer.from(sealed);
    if (b.length < 28) throw new Error('密文格式不正确');
    const d = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
}
