'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../../lib/client.js';
import { tableBox, tableCls } from '../../../../lib/ui.js';

interface Device {
  id: string;
  mine: boolean;
  deviceLabel: string;
  createdAt: string;
  lastSeenAt: string;
}

/** 已连接的插件（001 T042）：撤销后插件立即不能再上传，需要重新连接 */
export default function DevicesPage() {
  const [items, setItems] = useState<Device[]>([]);
  const [msg, setMsg] = useState('');
  const load = useCallback(async () => setItems((await api<{ items: Device[] }>('/api/devices')).items), []);
  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  const revoke = async (d: Device) => {
    try {
      await api(`/api/devices/${d.id}`, { method: 'DELETE' });
      setMsg(`已撤销「${d.deviceLabel}」`);
      await load();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '撤销失败');
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">已连接的插件</h1>
      {msg && <p className="rounded bg-gray-100 px-3 py-2 text-sm">{msg}</p>}
      <div className={tableBox}>
        <table className={tableCls}>
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-3 py-2">设备</th>
              <th className="px-3 py-2">连接时间</th>
              <th className="px-3 py-2">最近使用</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {items.map((d) => (
              <tr key={d.id} className="border-t border-gray-100">
                <td className="px-3 py-2">
                  {d.deviceLabel}
                  {!d.mine && <span className="ml-1 text-gray-400">（其他成员）</span>}
                </td>
                <td className="px-3 py-2">{d.createdAt.slice(0, 16).replace('T', ' ')}</td>
                <td className="px-3 py-2">{d.lastSeenAt.slice(0, 16).replace('T', ' ')}</td>
                <td className="px-3 py-2 text-right">
                  <button onClick={() => void revoke(d)} className="text-red-600 hover:underline">
                    撤销
                  </button>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={4} className="px-3 py-10 text-center text-gray-600">
                  <p className="font-medium text-gray-800">还没有连接插件</p>
                  <p className="mt-1">插件在你登录的拼多多商家后台里自动下载报表并上传，看板的数据都来自它。</p>
                  <a href="/extension/connect" className="mt-3 inline-block rounded bg-gray-900 px-3 py-1.5 text-white">
                    安装并连接插件
                  </a>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
