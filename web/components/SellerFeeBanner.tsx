'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/client.js';

/**
 * 面单、包材未设置时的提示（004 FR-017、T039）：configured = false 时显示「利润偏高」和设置入口。
 * 供 006 的利润页面使用；接口出错时不显示（不影响看板主体）。
 */
export function SellerFeeBanner({ storeId }: { storeId: string }) {
  const [configured, setConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    if (!storeId) return;
    api<{ configured: boolean }>(`/api/seller-fee?storeId=${encodeURIComponent(storeId)}`)
      .then((r) => setConfigured(r.configured))
      .catch(() => setConfigured(null));
  }, [storeId]);

  if (configured !== false) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <span>面单、包材未设置，利润偏高。</span>
      <a href="/settings/seller-fee" className="font-medium underline">
        去设置
      </a>
    </div>
  );
}
