'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, postJson } from '../../../../lib/client.js';
import { tableBox, tableCls } from '../../../../lib/ui.js';

interface StoreView {
  storeId: string;
  platform: string;
  /** 显示名：拼多多、淘宝、天猫 */
  platformLabel: string;
  platformStoreId: string;
  name: string;
  status: 'ACTIVE' | 'UNBOUND' | 'PENDING_DELETE';
  syncEnabled: boolean;
  boundAt: string;
  deleteAfter: string | null;
}

const STATUS: Record<StoreView['status'], string> = { ACTIVE: '同步中', UNBOUND: '已解绑（数据可查看）', PENDING_DELETE: '等待删除' };

/** 店铺管理（001 T037）：列表、解绑（可选择删除数据，30 天内可撤销）、撤销删除。绑定由插件发起 */
export default function StoresPage() {
  const [items, setItems] = useState<StoreView[]>([]);
  const [msg, setMsg] = useState('');
  const [unbinding, setUnbinding] = useState<StoreView | null>(null);
  const [deleteData, setDeleteData] = useState(false);

  const load = useCallback(async () => setItems((await api<{ items: StoreView[] }>('/api/stores')).items), []);
  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '操作失败');
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">店铺</h1>
      <p className="text-sm text-gray-600">在浏览器插件里登录拼多多、淘宝或天猫的商家后台即可绑定店铺；同一家店同一时间只能属于一个账号。</p>
      {msg && <p className="rounded bg-gray-100 px-3 py-2 text-sm">{msg}</p>}
      <div className={tableBox}>
        <table className={tableCls}>
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-3 py-2">店铺</th>
              <th className="px-3 py-2">平台</th>
              <th className="px-3 py-2">平台店铺 ID</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2">绑定时间</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.storeId} className="border-t border-gray-100">
                <td className="px-3 py-2">{s.name}</td>
                <td className="px-3 py-2">{s.platformLabel}</td>
                <td className="px-3 py-2">{s.platformStoreId}</td>
                <td className="px-3 py-2">
                  {STATUS[s.status]}
                  {s.status === 'ACTIVE' && !s.syncEnabled && <span className="ml-1 text-amber-700">（超出套餐，已暂停同步）</span>}
                  {s.deleteAfter && <span className="ml-1 text-gray-500">将于 {s.deleteAfter.slice(0, 10)} 永久删除</span>}
                </td>
                <td className="px-3 py-2">{s.boundAt.slice(0, 10)}</td>
                <td className="px-3 py-2 text-right">
                  {s.status !== 'PENDING_DELETE' && (
                    <button className="text-red-600 hover:underline" onClick={() => (setUnbinding(s), setDeleteData(false))}>
                      解绑
                    </button>
                  )}
                  {s.status === 'PENDING_DELETE' && (
                    <button className="text-gray-700 hover:underline" onClick={() => void run(() => postJson(`/api/stores/${s.storeId}/delete/cancel`, {}), '已撤销删除')}>
                      撤销删除
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                  还没有绑定店铺。安装浏览器插件并登录拼多多、淘宝或天猫的商家后台后会自动提示绑定。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {unbinding && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-md space-y-3 rounded-lg bg-white p-5 text-sm">
            <h2 className="text-base font-semibold">解绑「{unbinding.name}」</h2>
            <label className="flex gap-2">
              <input type="radio" checked={!deleteData} onChange={() => setDeleteData(false)} />
              保留数据：停止同步，历史利润仍可查看
            </label>
            <label className="flex gap-2">
              <input type="radio" checked={deleteData} onChange={() => setDeleteData(true)} />
              同时删除数据：30 天后永久删除这家店铺的全部数据，30 天内可以撤销
            </label>
            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setUnbinding(null)} className="rounded bg-gray-100 px-3 py-1.5">
                取消
              </button>
              <button
                onClick={() => {
                  const s = unbinding;
                  setUnbinding(null);
                  void run(() => postJson(`/api/stores/${s.storeId}/unbind`, { deleteData }), deleteData ? '已安排删除，30 天内可以撤销' : '已解绑');
                }}
                className="rounded bg-red-600 px-3 py-1.5 text-white"
              >
                确定解绑
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
