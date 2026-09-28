'use client';

import { usePathname } from 'next/navigation.js';
import { useEffect, useRef, useState } from 'react';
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
interface Link {
  href: string;
  label: string;
}

/** 导航分组：看板和体检是日常入口，成本和设置收进下拉菜单 */
const NAV: Array<Link | { label: string; items: Link[] }> = [
  { href: '/dashboard', label: '利润看板' },
  { href: '/diagnosis', label: 'AI 体检' },
  {
    label: '成本',
    items: [
      { href: '/costs', label: '成本表' },
      { href: '/costs/import', label: '导入成本' },
      { href: '/costs/missing', label: '缺成本商品' },
      { href: '/settings/seller-fee', label: '面单包材' },
    ],
  },
  {
    label: '设置',
    items: [
      { href: '/settings/stores', label: '店铺' },
      { href: '/settings/devices', label: '插件' },
      { href: '/settings/members', label: '成员' },
      { href: '/settings/push', label: '企业微信推送' },
      { href: '/settings/plan', label: '套餐' },
    ],
  },
];

/** 按店铺操作的页面（成本、面单包材）才显示「当前店铺」切换；看板用自己的店铺筛选 */
const STORE_SCOPED = ['/costs', '/settings/seller-fee'];

const isActive = (path: string, href: string) => (href === '/costs' ? path === '/costs' : path === href || path.startsWith(`${href}/`));

/** 点外面或按 Esc 关闭的下拉菜单 */
function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

function Menu({ label, active, children, align = 'left' }: { label: React.ReactNode; active?: boolean; children: React.ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false));
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className={`flex items-center gap-1 rounded-md px-3 py-1.5 ${active ? 'bg-gray-100 font-medium text-gray-900' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'}`}>
        {label}
        <span className="text-xs text-gray-400">▾</span>
      </button>
      {open && <div className={`absolute z-20 mt-1 min-w-40 rounded-lg border border-gray-200 bg-white py-1 shadow-lg ${align === 'right' ? 'right-0' : 'left-0'}`}>{children}</div>}
    </div>
  );
}

const menuItem = 'block w-full px-4 py-2 text-left text-sm hover:bg-gray-50';

/** 登录后的顶部栏（001 T022、T056）：导航、租户切换 / 新建、店铺切换（仅按店铺操作的页面）、通知、账号菜单 */
export function AppHeader() {
  const path = usePathname() ?? '';
  const [me, setMe] = useState<Me | null>(null);
  const [stores, setStores] = useState<StoreItem[]>([]);
  const [store, setStore] = useState('');
  const [unread, setUnread] = useState(0);
  const [mobileOpen, setMobileOpen] = useState(false);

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

  const cancelDelete = async () => {
    await postJson('/api/tenants/current/delete/cancel', {});
    window.location.reload();
  };

  const select = 'rounded-md border border-gray-300 bg-white px-2 py-1 text-sm';
  const storeScoped = STORE_SCOPED.some((p) => path === p || path.startsWith(`${p}/`));
  const linkClass = (href: string) => `rounded-md px-3 py-1.5 ${isActive(path, href) ? 'bg-gray-100 font-medium text-gray-900' : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'}`;

  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white/95 backdrop-blur">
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
      <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5">
        <a href="/dashboard" className="mr-2 font-semibold tracking-tight">
          利润工作台
        </a>
        <nav className="hidden items-center gap-1 text-sm md:flex">
          {NAV.map((n) =>
            'href' in n ? (
              <a key={n.href} href={n.href} className={linkClass(n.href)}>
                {n.label}
              </a>
            ) : (
              <Menu key={n.label} label={n.label} active={n.items.some((i) => isActive(path, i.href))}>
                {n.items.map((i) => (
                  <a key={i.href} href={i.href} className={`${menuItem} ${isActive(path, i.href) ? 'font-medium text-gray-900' : 'text-gray-700'}`}>
                    {i.label}
                  </a>
                ))}
              </Menu>
            ),
          )}
        </nav>
        <div className="ml-auto flex items-center gap-2 text-sm">
          {storeScoped && stores.length > 0 && (
            <label className="hidden items-center gap-1 text-gray-500 sm:flex">
              店铺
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
            </label>
          )}
          {me && (
            <select className={`${select} hidden max-w-40 sm:block`} value={me.activeTenantId ?? ''} onChange={(e) => void switchTenant(e.target.value)} title="切换租户">
              {me.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              <option value="__new">＋ 新建租户</option>
            </select>
          )}
          <a href="/notifications" className="relative rounded-md px-2 py-1.5 text-gray-600 hover:bg-gray-50 hover:text-gray-900" title="通知">
            通知
            {unread > 0 && <span className="absolute -right-1 -top-0.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] leading-4 text-white">{unread}</span>}
          </a>
          {me && (
            <Menu label={<span className="text-gray-600">{me.user.phoneMasked}</span>} align="right">
              <a href="/settings/account" className={`${menuItem} text-gray-700`}>
                账号设置
              </a>
              <button onClick={() => void logout()} className={`${menuItem} text-gray-700`}>
                退出登录
              </button>
            </Menu>
          )}
          <button className="rounded-md border border-gray-300 px-2 py-1 md:hidden" onClick={() => setMobileOpen(!mobileOpen)} aria-expanded={mobileOpen}>
            菜单
          </button>
        </div>
      </div>
      {mobileOpen && (
        <nav className="border-t border-gray-100 px-4 py-2 text-sm md:hidden">
          {NAV.flatMap((n) => ('href' in n ? [n] : n.items.map((i) => ({ ...i, label: `${n.label} · ${i.label}` })))).map((l) => (
            <a key={l.href} href={l.href} className={`block rounded-md px-2 py-2 ${isActive(path, l.href) ? 'bg-gray-100 font-medium' : 'text-gray-700'}`}>
              {l.label}
            </a>
          ))}
          {storeScoped && stores.length > 0 && (
            <select
              className={`${select} mt-2 w-full sm:hidden`}
              value={store}
              onChange={(e) => {
                writeCurrentStore(e.target.value);
                window.location.reload();
              }}
            >
              {stores.map((s) => (
                <option key={s.storeId} value={s.storeId}>
                  店铺：{s.name}
                </option>
              ))}
            </select>
          )}
          {me && (
            <select className={`${select} mt-2 w-full`} value={me.activeTenantId ?? ''} onChange={(e) => void switchTenant(e.target.value)}>
              {me.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              <option value="__new">＋ 新建租户</option>
            </select>
          )}
        </nav>
      )}
    </header>
  );
}
