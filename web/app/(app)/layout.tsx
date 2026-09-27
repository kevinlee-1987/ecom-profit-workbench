import type { ReactNode } from 'react';
import { AppHeader } from '../../components/AppHeader.js';

/** 登录后的外壳（001 T022，替换 004 T003 的开发版）：导航、租户和店铺切换 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen">
      <AppHeader />
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
