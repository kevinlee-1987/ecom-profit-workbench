import { randomInt, randomUUID } from 'node:crypto';
import { phoneHash } from '@pdd-profit/server/auth/phone-crypto.js';
import { createSession } from '@pdd-profit/server/auth/session.js';
import { completeLogin } from '@pdd-profit/server/auth/signup.js';
import { describe, expect, it } from 'vitest';
import { POST as BIND } from '../../app/api/stores/bind/route.js';
import { POST as TRANSFER } from '../../app/api/stores/transfer/route.js';
import { authDeps } from '../../lib/deps.js';

/**
 * 店铺绑定、转移只接受插件（设备令牌）：店铺归属来自卖家已登录的拼多多后台，
 * 网页会话提交的 platformStoreId 无法证明归属，不能用来抢占别人的店铺。
 */
describe('绑定、转移店铺只接受插件请求', () => {
  it('网页会话 → 403 DEVICE_REQUIRED，不创建店铺', async () => {
    const deps = authDeps();
    const phone = `137${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
    const r = await completeLogin(deps, { phone, hash: phoneHash(phone, deps.cfg.phoneHmacKey), existing: null, termsOk: true, ip: null, userAgent: 'test' });
    const tenantId = r.activeTenantId ?? '';
    const sid = (await createSession(deps.db, { userId: r.user.id, activeTenantId: tenantId, ip: null, userAgent: 'test' })).token;
    const platformStoreId = `PDD-${randomUUID().slice(0, 8)}`;
    for (const [path, POST, body] of [
      ['bind', BIND, { platform: 'PDD', platformStoreId, storeName: '店' }],
      ['transfer', TRANSFER, { platform: 'PDD', platformStoreId, confirm: true }],
    ] as const) {
      const res = await POST(
        new Request(`http://localhost/api/stores/${path}`, {
          method: 'POST',
          headers: { cookie: `sid=${sid}`, origin: 'http://localhost', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      expect({ path, status: res.status, code: ((await res.json()) as { error: { code: string } }).error.code }).toEqual({ path, status: 403, code: 'DEVICE_REQUIRED' });
    }
    expect(await deps.db.store.count({ where: { tenantId } })).toBe(0);
  });
});
