'use client';

import { useEffect, useState } from 'react';
import { readDevIdentity, writeDevIdentity } from '../lib/client.js';

/**
 * 开发替身：在页面上设置当前租户、用户和店铺（写入 cookie `dev_session` 和 `dev_store`）。
 * 只在非生产环境有效（服务端 resolveIdentity 在生产环境不认这个 cookie）；001 落地后换成真正的登录和店铺切换。
 */
export function DevIdentityBar() {
  const [tenantId, setTenantId] = useState('');
  const [userId, setUserId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const id = readDevIdentity();
    setTenantId(id.tenantId);
    setUserId(id.userId);
    setStoreId(id.storeId);
  }, []);

  const save = () => {
    writeDevIdentity({ tenantId: tenantId.trim(), userId: userId.trim() || 'u1', storeId: storeId.trim() });
    setSaved(true);
    window.location.reload();
  };

  const input = 'w-28 rounded border border-gray-300 px-2 py-1 text-xs';
  return (
    <div className="flex items-center gap-2 text-xs text-gray-500">
      <span title="001 登录上线前的开发替身">开发身份</span>
      <input className={input} placeholder="租户" value={tenantId} onChange={(e) => setTenantId(e.target.value)} />
      <input className={input} placeholder="用户" value={userId} onChange={(e) => setUserId(e.target.value)} />
      <input className={input} placeholder="店铺" value={storeId} onChange={(e) => setStoreId(e.target.value)} />
      <button className="rounded bg-gray-800 px-2 py-1 text-white" onClick={save}>
        {saved ? '已保存' : '切换'}
      </button>
    </div>
  );
}
