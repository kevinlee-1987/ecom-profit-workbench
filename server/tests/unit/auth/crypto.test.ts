import { describe, expect, it } from 'vitest';
import { containsPhone, decryptPhone, encryptPhone, maskPhone, normalizePhone, phoneHash } from '../../../src/auth/phone-crypto.js';
import { base32, base32Decode, generateToken, hashToken } from '../../../src/auth/tokens.js';
import { AuditPhoneLeakError, writeAudit } from '../../../src/shared/audit.js';
import type { Db } from '../../../src/shared/db.js';

describe('令牌（001 T005）', () => {
  it('32 字节随机数的 base32（52 个字符），每次不同；哈希为 SHA-256', () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Z2-7]{52}$/);
    expect(generateToken()).not.toBe(a);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).toBe(hashToken(a));
  });
  it('base32 往返', () => {
    const buf = Buffer.from('hello, 利润');
    expect(base32Decode(base32(buf))).toEqual(buf);
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });
});

describe('手机号保护（001 T006，research R14）', () => {
  const key = Buffer.alloc(32, 1);
  it('只接受中国大陆 11 位手机号，去掉 +86', () => {
    expect(normalizePhone('+86 139-0000-1111')).toBe('13900001111');
    expect(normalizePhone('008613900001111')).toBe('13900001111');
    for (const bad of ['12900001111', '1390000111', '23900001111', 'abc']) expect(() => normalizePhone(bad), bad).toThrow();
  });
  it('AES-256-GCM 往返，每次密文不同；密文被篡改时解密失败', () => {
    const a = encryptPhone('13900001111', key);
    expect(encryptPhone('13900001111', key)).not.toBe(a);
    expect(decryptPhone(a, key)).toBe('13900001111');
    const raw = Buffer.from(a, 'base64');
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    expect(() => decryptPhone(raw.toString('base64'), key)).toThrow();
    expect(() => decryptPhone(a, Buffer.alloc(32, 2))).toThrow();
  });
  it('HMAC 查找键与脱敏', () => {
    expect(phoneHash('13900001111', 'k'.repeat(32))).toBe(phoneHash('13900001111', 'k'.repeat(32)));
    expect(phoneHash('13900001111', 'k'.repeat(32))).not.toBe(phoneHash('13900001111', 'j'.repeat(32)));
    expect(maskPhone('13900001111')).toBe('139****1111');
    expect(containsPhone('联系 13900001111')).toBe(true);
    expect(containsPhone('139****1111')).toBe(false);
  });
});

describe('审计日志（001 T007）', () => {
  it('写入时带上全部字段；before / after / reason 中出现手机号明文时拒绝', async () => {
    const rows: unknown[] = [];
    const db = { auditLog: { create: async (a: { data: unknown }) => void rows.push(a.data) } } as unknown as Db;
    await writeAudit(db, { tenantId: 't1', actorType: 'USER', actorId: 'u1', action: 'member.invite', targetType: 'Invitation', targetId: 'i1', after: { phone: '139****1111', role: 'VIEWER' } });
    expect(rows).toEqual([{ tenantId: 't1', actorType: 'USER', actorId: 'u1', action: 'member.invite', targetType: 'Invitation', targetId: 'i1', after: { phone: '139****1111', role: 'VIEWER' } }]);
    await expect(
      writeAudit(db, { actorType: 'OPERATOR', actorId: 'op', action: 'login_link.issue', targetType: 'OneTimeLoginLink', targetId: 'l1', after: { phone: '13900001111' } }),
    ).rejects.toBeInstanceOf(AuditPhoneLeakError);
    await expect(writeAudit(db, { actorType: 'SYSTEM', actorId: 's', action: 'user.disable', targetType: 'User', targetId: 'u', reason: '手机 13900001111 投诉' })).rejects.toBeInstanceOf(AuditPhoneLeakError);
    expect(rows).toHaveLength(1);
  });
});
