'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../../../lib/client.js';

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
      <table className="min-w-full rounded-lg bg-white text-sm">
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
              <td colSpan={4} className="px-3 py-6 text-center text-gray-500">
                还没有连接插件。
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
