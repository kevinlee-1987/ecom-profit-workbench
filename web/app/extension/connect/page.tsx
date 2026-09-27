'use client';

import { useEffect, useState } from 'react';
import { api, ApiError, postJson } from '../../../lib/client.js';

interface Me {
  tenants: Array<{ id: string; name: string; role: string }>;
  activeTenantId: string | null;
}

type ChromeRuntime = { runtime?: { sendMessage?: (extId: string, msg: unknown, cb?: (res: unknown) => void) => void } };

/**
 * 连接浏览器插件（001 research R3、T042）：需要已登录；属于多个租户时先选择租户（US5-4）；
 * 确认后签发设备令牌，通过 chrome.runtime.sendMessage 交给插件，令牌不在网页上显示。
 */
export default function ConnectPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [ext, setExt] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [label, setLabel] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setExt(q.get('ext') ?? '');
    setLabel(navigator.platform ? `浏览器插件（${navigator.platform}）`.slice(0, 40) : '浏览器插件');
    api<Me>('/api/me')
      .then((m) => {
        setMe(m);
        setTenantId(m.activeTenantId ?? m.tenants[0]?.id ?? '');
      })
      .catch(() => (window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`));
  }, []);

  const connect = async () => {
    setState('busy');
    setMsg('');
    try {
      const { token } = await postJson<{ token: string }>('/api/devices/issue', { extensionId: ext, tenantId, deviceLabel: label });
      const chrome = (globalThis as { chrome?: ChromeRuntime }).chrome;
      if (!chrome?.runtime?.sendMessage) throw new Error('请在安装了插件的 Chrome / Edge 浏览器中打开这个页面');
      chrome.runtime.sendMessage(ext, { type: 'DEVICE_TOKEN', token });
      setState('done');
    } catch (e) {
      setState('idle');
      setMsg(e instanceof ApiError || e instanceof Error ? e.message : '连接失败');
    }
  };

  if (!ext) return <p className="p-6 text-sm">链接不完整，请从插件里重新点「登录」。</p>;
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-gray-200 bg-white p-6 text-sm">
        <h1 className="text-lg font-semibold">连接浏览器插件</h1>
        {state === 'done' ? (
          <p>已连接，可以关闭这个页面，回到插件继续。</p>
        ) : (
          <>
            {me && me.tenants.length > 1 && (
              <label className="block">
                连接到哪个租户
                <select value={tenantId} onChange={(e) => setTenantId(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-2 py-1">
                  {me.tenants.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block">
              设备名称
              <input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-2 py-1" />
            </label>
            <p className="text-gray-500">插件会用这个账号的身份同步你店铺的报表；可以随时在「设备」页面撤销。</p>
            <button disabled={!me || !tenantId || state === 'busy'} onClick={() => void connect()} className="w-full rounded bg-gray-900 py-2 text-white disabled:opacity-50">
              确认连接
            </button>
          </>
        )}
        {msg && <p className="text-red-700">{msg}</p>}
      </div>
    </main>
  );
}
