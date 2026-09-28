'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, onCurrentStore, postJson } from '../../../../lib/client.js';
import { NoStore } from '../../../../components/NoStore.js';
import { tableBox, tableCls } from '../../../../lib/ui.js';

interface Missing {
  productId: string;
  skuId: string;
  merchantCode: string | null;
  productName: string | null;
  skuSpec: string | null;
  orderCount: number;
  income: string;
}

/** 缺成本的商品（004 T034）：按成交额排序，可以单个在线补录，也可以导出为模板批量补录 */
export default function MissingCostPage() {
  const [storeId, setStoreId] = useState('');
  const [items, setItems] = useState<Missing[] | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');

  useEffect(() => onCurrentStore(setStoreId), []);

  const load = useCallback(async () => {
    if (!storeId) return;
    setItems((await api<{ items: Missing[] }>(`/api/costs/missing?storeId=${encodeURIComponent(storeId)}`)).items);
  }, [storeId]);

  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  /** 单个补录：有商家编码按商家编码（多店共用），否则按 SKU ID（仅本店）；不填日期，适用全部历史（FR-009） */
  const save = async (m: Missing) => {
    const cost = edit[m.skuId]?.trim();
    if (!cost) return;
    setMsg('');
    try {
      await postJson('/api/costs/records/reprice', {
        keyType: m.merchantCode ? 'MERCHANT_CODE' : 'SKU_ID',
        keyValue: m.merchantCode ?? m.skuId,
        storeId: m.merchantCode ? null : storeId,
        unitCost: cost,
        effectiveFrom: '1970-01-01',
      });
      setMsg(`已补录 ${m.productName ?? m.skuId}，利润会自动重算`);
      await load();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '保存失败');
    }
  };

  if (!storeId) return <NoStore />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">缺成本的商品</h1>
        <a href={`/api/costs/template?storeId=${encodeURIComponent(storeId)}&source=missing`} className="ml-auto rounded bg-gray-900 px-3 py-1.5 text-sm text-white">
          导出为模板
        </a>
      </div>
      <p className="text-sm text-gray-600">这些商品的订单没有找到成本，利润按成本缺失处理。按成交额从高到低排列，先补大头。</p>
      {msg && <p className="rounded bg-gray-100 px-3 py-2 text-sm">{msg}</p>}
      <div className={tableBox}>
        <table className={tableCls}>
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-3 py-2">商品</th>
              <th className="px-3 py-2">商家编码</th>
              <th className="px-3 py-2">SKU ID</th>
              <th className="px-3 py-2">订单数</th>
              <th className="px-3 py-2">成交额</th>
              <th className="px-3 py-2">单件成本</th>
            </tr>
          </thead>
          <tbody>
            {items?.map((m) => (
              <tr key={m.skuId} className="border-t border-gray-100">
                <td className="px-3 py-2">
                  {m.productName ?? m.productId} <span className="text-gray-400">{m.skuSpec ?? ''}</span>
                </td>
                <td className="px-3 py-2">{m.merchantCode ?? '—'}</td>
                <td className="px-3 py-2">{m.skuId}</td>
                <td className="px-3 py-2">{m.orderCount}</td>
                <td className="px-3 py-2">{Number(m.income).toFixed(2)}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <input
                    value={edit[m.skuId] ?? ''}
                    onChange={(e) => setEdit({ ...edit, [m.skuId]: e.target.value })}
                    className="w-20 rounded border border-gray-300 px-2 py-1"
                    placeholder="元"
                  />
                  <button onClick={() => void save(m)} className="ml-2 text-gray-700 hover:underline">
                    保存
                  </button>
                </td>
              </tr>
            ))}
            {items?.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-gray-500">
                  没有缺成本的商品。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
