'use client';

import { useEffect, useState } from 'react';
import { api, postJson, readCurrentStore, writeCurrentStore } from '../lib/client.js';

interface Me {
  user: { nickname: string; phoneMasked: string };
  tenants: Array<{ id: string; name: string; role: string }>;
  activeTenantId: string | null;
  role: string | null;
  pendingDeleteAfter: string | null;
}
interface StoreItem {
  storeId: string;
  name: string;
  status: string;
}

const NAV = [
  { href: '/dashboard', label: '利润看板' },
  { href: '/diagnosis', label: '体检' },
  { href: '/costs', label: '成本表' },
  { href: '/costs/import', label: '导入成本' },
  { href: '/costs/missing', label: '缺成本商品' },
  { href: '/settings/seller-fee', label: '面单包材' },
  { href: '/settings/stores', label: '店铺' },
  { href: '/settings/members', label: '成员' },
  { href: '/settings/devices', label: '插件' },
  { href: '/settings/push', label: '推送' },
  { href: '/settings/plan', label: '套餐' },
];

/** 登录后的顶部栏（001 T022、T056）：导航、租户切换 / 新建、店铺切换、通知、账号设置、退出 */
export function AppHeader() {
  const [me, setMe] = useState<Me | null>(null);
  const [stores, setStores] = useState<StoreItem[]>([]);
  const [store, setStore] = useState('');
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    api<Me>('/api/me')
      .then(setMe)
      .catch(() => (window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`));
    api<{ items: StoreItem[] }>('/api/stores')
      .then((r) => {
        const active = r.items.filter((s) => s.status === 'ACTIVE' || s.status === 'UNBOUND');
        setStores(active);
        const cur = readCurrentStore();
        const pick = active.find((s) => s.storeId === cur)?.storeId ?? active[0]?.storeId ?? '';
        if (pick !== cur) writeCurrentStore(pick);
        setStore(pick);
      })
      .catch(() => setStores([]));
    api<{ unread: number }>('/api/me/notifications')
      .then((r) => setUnread(r.unread))
      .catch(() => setUnread(0));
  }, []);

  const switchTenant = async (tenantId: string) => {
    if (tenantId === '__new') {
      const name = window.prompt('新租户名称（例如公司名）');
      if (name) await postJson('/api/tenants', { name });
    } else await postJson('/api/auth/switch-tenant', { tenantId });
    writeCurrentStore('');
    window.location.reload();
  };

  const logout = async () => {
    await postJson('/api/auth/logout', {});
    window.location.href = '/login';
  };

  const select = 'rounded border border-gray-300 px-2 py-1 text-sm';
  const cancelDelete = async () => {
    await postJson('/api/tenants/current/delete/cancel', {});
    window.location.reload();
  };

  return (
    <header className="border-b border-gray-200 bg-white">
      {me?.pendingDeleteAfter && (
        <div className="bg-red-600 px-4 py-2 text-center text-sm text-white">
          当前租户已申请注销，数据将于 {new Date(me.pendingDeleteAfter).toLocaleDateString('zh-CN')} 永久删除，期间无法查看和同步。
          {me.role === 'OWNER' && (
            <button onClick={() => void cancelDelete()} className="ml-2 underline">
              撤销注销
            </button>
          )}
        </div>
      )}
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <span className="font-semibold">利润工作台</span>
        <nav className="flex flex-wrap gap-4 text-sm">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} className="text-gray-600 hover:text-gray-900">
              {n.label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-sm">
          {me && (
            <select className={select} value={me.activeTenantId ?? ''} onChange={(e) => void switchTenant(e.target.value)}>
              {me.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              <option value="__new">＋ 新建租户</option>
            </select>
          )}
          {stores.length > 0 && (
            <select
              className={select}
              value={store}
              onChange={(e) => {
                writeCurrentStore(e.target.value);
                window.location.reload();
              }}
            >
              {stores.map((s) => (
                <option key={s.storeId} value={s.storeId}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
          <a href="/notifications" className="text-gray-600 hover:text-gray-900">
            通知{unread > 0 && <span className="ml-1 rounded-full bg-red-600 px-1.5 text-xs text-white">{unread}</span>}
          </a>
          {me && (
            <a href="/settings/account" className="text-gray-500 hover:text-gray-900">
              {me.user.phoneMasked}
            </a>
          )}
          <button onClick={() => void logout()} className="text-gray-500 hover:text-gray-900">
            退出
          </button>
        </div>
      </div>
    </header>
  );
}
