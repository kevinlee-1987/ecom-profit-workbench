'use client';

import { useState } from 'react';
import { ApiError, postJson } from '../../lib/client.js';

/**
 * 看板上的体检入口（007 T027）：一键体检按钮与输入框，使用筛选栏当前选中的店铺；统计期默认 7 天，可选 30 天（超出套餐置灰）。
 * 只读：体检只给建议，不操作任何平台的后台。
 */
export function DiagnoseEntry({ storeIds, allStores, visibleDays }: { storeIds: readonly string[]; allStores: boolean; visibleDays: number | null }) {
  const [days, setDays] = useState<7 | 30>(7);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const stores = allStores ? 'all' : [...storeIds];

  const go = async (path: string, body: Record<string, unknown>) => {
    setMsg('');
    setBusy(true);
    try {
      const r = await postJson<{ runId?: string; reply?: string }>(path, body);
      if (r.runId) window.location.href = `/diagnosis/${r.runId}`;
      else if (r.reply) setMsg(r.reply);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'QUOTA_EXCEEDED') setMsg(`${e.message}。升级套餐可获得更多次数。`);
      else setMsg(e instanceof Error ? e.message : '体检发起失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-blue-200 bg-blue-50/50 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <button disabled={busy || storeIds.length === 0} onClick={() => void go('/api/diagnosis/runs', { storeIds: stores, days })} className="rounded bg-blue-600 px-3 py-1.5 font-medium text-white disabled:opacity-50">
          一键体检
        </button>
        <select className="rounded border border-gray-300 bg-white px-2 py-1" value={days} onChange={(e) => setDays(e.target.value === '30' ? 30 : 7)}>
          <option value="7">近 7 天</option>
          <option value="30" disabled={visibleDays !== null && visibleDays < 30}>
            近 30 天{visibleDays !== null && visibleDays < 30 ? `（当前套餐可查看最近 ${visibleDays} 天）` : ''}
          </option>
        </select>
        <form
          className="flex flex-1 gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void go('/api/diagnosis/intent', { text: text.trim(), storeIds: stores });
          }}
        >
          <input className="min-w-40 flex-1 rounded border border-gray-300 px-2 py-1" maxLength={200} placeholder="也可以输入「帮我体检」" value={text} onChange={(e) => setText(e.target.value)} />
          <button disabled={busy} className="rounded border border-gray-300 bg-white px-2 py-1">
            发送
          </button>
        </form>
        <a href="/diagnosis" className="text-blue-700 underline">
          体检历史
        </a>
      </div>
      <p className="mt-2 text-xs text-gray-500">体检会把去除名称后的经营数值发送给第三方大模型生成文字；结论由系统按规则计算，报告中的数字都来自你的数据。</p>
      {msg && <p className="mt-1 text-gray-700">{msg}</p>}
    </section>
  );
}
