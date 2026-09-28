import { afterEach, describe, expect, it, vi } from 'vitest';
import { setApiFetch } from '../../src/core/api-client';
import { bind, bindingFor, refreshBindings, transfer } from '../../src/core/binding';
import { getLocal, setLocal } from '../../src/storage/local';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const login = () => setLocal('auth', { deviceToken: 'dev-token', obtainedAt: '2026-09-28T00:00:00Z' });

const SERVER_STORES = [
  { storeId: 's-pdd', platform: 'PDD', shopType: null, platformStoreId: 'SAME', name: '拼多多店', status: 'ACTIVE', syncEnabled: true },
  { storeId: 's-tb', platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: 'SAME', name: '天猫店', status: 'ACTIVE', syncEnabled: true },
  { storeId: 's-dy', platform: 'DOUYIN', shopType: null, platformStoreId: 'D1', name: '抖店', status: 'ACTIVE', syncEnabled: true },
  { storeId: 's-old', platform: 'PDD', shopType: null, platformStoreId: 'OLD', name: '已解绑', status: 'UNBOUND', syncEnabled: false },
];

afterEach(() => setApiFetch((i, init) => fetch(i, init)));

/** 009 T015：多个平台的店铺绑定 */
describe('店铺绑定按平台', () => {
  it('刷新时保留所有已支持平台的有效店铺；两个平台出现相同的店铺 ID 时不会串', async () => {
    await login();
    setApiFetch(async () => json(200, { items: SERVER_STORES }));
    const list = await refreshBindings();
    expect(list.map((b) => [b.storeId, b.platform, b.shopType ?? null])).toEqual([
      ['s-pdd', 'PDD', null],
      ['s-tb', 'TAOBAO', 'TMALL'],
    ]);
    expect((await bindingFor('PDD', 'SAME'))?.storeId).toBe('s-pdd');
    expect((await bindingFor('TAOBAO', 'SAME'))?.storeId).toBe('s-tb');
    expect(await bindingFor('TAOBAO', 'D1')).toBeNull();
  });

  it('绑定和转移发送适配器的平台和识别到的店铺类型', async () => {
    await login();
    const bodies: unknown[] = [];
    setApiFetch(
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/api/stores')) return json(200, { items: SERVER_STORES });
        bodies.push(JSON.parse(String(init?.body)));
        return json(200, { storeId: 's-tb', status: 'BOUND' });
      }),
    );
    expect(await bind('TAOBAO', { platformStoreId: 'SAME', storeName: '天猫店', shopType: 'TMALL' })).toEqual({ kind: 'BOUND', storeId: 's-tb' });
    expect(await transfer('TAOBAO', { platformStoreId: 'SAME', storeName: '天猫店', shopType: 'TMALL' })).toEqual({ kind: 'BOUND', storeId: 's-tb' });
    await bind('PDD', { platformStoreId: 'P1', storeName: '拼多多店' });
    expect(bodies).toEqual([
      { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: 'SAME', storeName: '天猫店' },
      { platform: 'TAOBAO', shopType: 'TMALL', platformStoreId: 'SAME', confirm: true },
      { platform: 'PDD', platformStoreId: 'P1', storeName: '拼多多店' },
    ]);
    expect((await getLocal('bindings')).length).toBe(2);
  });

  it('店铺类型变了（SHOP_TYPE_CHANGED）：提示先在网页上解绑', async () => {
    await login();
    setApiFetch(async () => json(409, { error: { code: 'SHOP_TYPE_CHANGED', message: '店铺类型已变化，请先在网页上解绑原来的店，再重新绑定' } }));
    expect(await bind('TAOBAO', { platformStoreId: 'SAME', storeName: '天猫店', shopType: 'TMALL' })).toEqual({ kind: 'SHOP_TYPE_CHANGED', message: '店铺类型已变化，请先在网页上解绑原来的店，再重新绑定' });
  });
});
