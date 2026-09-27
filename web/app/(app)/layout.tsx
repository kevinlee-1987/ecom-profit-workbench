import type { ReactNode } from 'react';
import { DevIdentityBar } from '../../components/DevIdentityBar.js';

/**
 * 登录后的外壳（004 T003）：顶部导航 + 店铺切换。
 * 001 落地前是最简版本：身份和店铺用开发替身（DevIdentityBar），001 实现登录与店铺列表时整体替换。
 */
const NAV = [
  { href: '/costs', label: '成本表' },
  { href: '/costs/import', label: '导入成本' },
  { href: '/costs/missing', label: '缺成本商品' },
  { href: '/settings/seller-fee', label: '面单包材' },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold">利润工作台</span>
          <nav className="flex flex-wrap gap-4 text-sm">
            {NAV.map((n) => (
              <a key={n.href} href={n.href} className="text-gray-600 hover:text-gray-900">
                {n.label}
              </a>
            ))}
          </nav>
          <div className="ml-auto">
            <DevIdentityBar />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
