'use client';

import { useEffect, useState } from 'react';
import { api, postJson } from '../../../lib/client.js';

interface Item {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
  read: boolean;
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const day = (v: unknown) => (typeof v === 'string' ? new Date(v).toLocaleDateString('zh-CN') : '');

function describe(n: Item): string {
  const p = n.payload;
  switch (n.type) {
    case 'STORE_TRANSFERRED_OUT':
      return `店铺「${str(p.storeName)}」已被绑定到其他账号，本租户不再同步这家店的数据。`;
    case 'SYNC_PAUSED_BY_PLAN':
      return `当前套餐最多同步 ${str(p.maxStores)} 家店，已暂停 ${str(p.pausedStores)} 家店的同步，请在「店铺」页选择要保留的店铺。`;
    case 'DELETE_SCHEDULED':
      return p.storeName ? `店铺「${str(p.storeName)}」的数据将于 ${day(p.deleteAfter)} 删除，在此之前可以撤销。` : `租户将于 ${day(p.deleteAfter)} 删除，在此之前可以撤销。`;
    case 'QUOTA_NEAR_LIMIT':
      return `额度即将用完（已用 ${str(p.used)} / ${str(p.limit)}）。`;
    default:
      return n.type;
  }
}

/** 通知中心（001 T056）：站内信；企业微信推送由 007 负责 */
export default function NotificationsPage() {
  const [items, setItems] = useState<Item[]>([]);
  const load = () => void api<{ items: Item[] }>('/api/me/notifications').then((r) => setItems(r.items));
  useEffect(load, []);

  const read = async (id: string) => {
    await postJson(`/api/me/notifications/${id}/read`, {});
    load();
  };

  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold">通知</h1>
      {items.length === 0 && (
        <div className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-600">
          <p className="font-medium text-gray-800">暂无通知</p>
          <p className="mt-1">店铺被转出、额度快用完、同步暂停等情况会在这里提醒你。</p>
        </div>
      )}
      <ul className="space-y-2">
        {items.map((n) => (
          <li key={n.id} className={`rounded border px-4 py-3 text-sm ${n.read ? 'border-gray-100 text-gray-500' : 'border-blue-200 bg-blue-50'}`}>
            <div className="flex items-start justify-between gap-4">
              <p>{describe(n)}</p>
              {!n.read && (
                <button className="shrink-0 text-xs text-blue-700 underline" onClick={() => void read(n.id)}>
                  标为已读
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-gray-400">{new Date(n.createdAt).toLocaleString('zh-CN')}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
