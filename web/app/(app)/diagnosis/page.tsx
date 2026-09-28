'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client.js';
import { storeList } from '../../../lib/diagnosis-stores.js';

interface Item {
  runId: string;
  trigger: 'MANUAL' | 'WEEKLY_AUTO';
  storeNames: string[];
  stores?: Array<{ name: string; platformLabel: string }>;
  period: { from: string; to: string };
  status: string;
  generator: string | null;
  createdAt: string;
}

const STATUS: Record<string, string> = { QUEUED: '排队中', GATHERING: '准备数据', WRITING: '生成报告', DONE: '已完成', FAILED: '失败' };

/** 体检历史（007 T026）：按时间倒序，标注每周自动体检和模板生成 */
export default function DiagnosisHistoryPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<{ items: Item[] }>('/api/diagnosis/runs')
      .then((r) => setItems(r.items))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : '加载失败'));
  }, []);

  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">体检历史</h1>
        <a href="/dashboard/breakeven" className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
          去看板发起体检
        </a>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {items && items.length === 0 && (
        <div className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-600">
          <p className="font-medium text-gray-800">还没有体检记录</p>
          <p className="mt-1">在看板上点「一键体检」，约 1 分钟得到一份报告：哪些推广计划在亏钱、哪些商品利润偏低、数据是否及时。</p>
        </div>
      )}
      <ul className="space-y-2">
        {items?.map((r) => (
          <li key={r.runId} className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm shadow-xs hover:border-gray-300">
            <a href={`/diagnosis/${r.runId}`} className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {storeList(r.stores, r.storeNames)}
                {r.trigger === 'WEEKLY_AUTO' && <span className="ml-2 rounded bg-gray-100 px-1.5 text-xs text-gray-600">每周自动体检</span>}
                {r.generator === 'TEMPLATE' && <span className="ml-2 rounded bg-amber-50 px-1.5 text-xs text-amber-800">模板生成</span>}
              </span>
              <span className="text-gray-500">
                {r.period.from}～{r.period.to} · {STATUS[r.status] ?? r.status} · {new Date(r.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
