import type { ReactNode } from 'react';
import './globals.css';

export const metadata = { title: '利润工作台' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
