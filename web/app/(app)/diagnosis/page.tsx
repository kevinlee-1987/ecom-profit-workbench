'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client.js';

interface Item {
  runId: string;
  trigger: 'MANUAL' | 'WEEKLY_AUTO';
  storeNames: string[];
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
        <a href="/dashboard/breakeven" className="text-sm text-blue-700 underline">
          去看板发起体检
        </a>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {items && items.length === 0 && <p className="text-sm text-gray-500">还没有体检记录，在看板上点「一键体检」开始。</p>}
      <ul className="space-y-2">
        {items?.map((r) => (
          <li key={r.runId} className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm">
            <a href={`/diagnosis/${r.runId}`} className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {r.storeNames.join('、')}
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
