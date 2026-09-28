'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/client.js';
import { storeList } from '../../lib/diagnosis-stores.js';

/**
 * 体检报告（007 T026）：总体判断、按严重程度排列的问题（问题、依据、建议）、数据不足未检查的项目、统计期、生成方式。
 * 点击问题下的数字标签（FactChip）展开对应的原始数据；进行中每 2 秒轮询一次状态。
 */
interface Fact {
  key: string;
  text: string;
  label: string;
  subject: { kind: string; name: string } | null;
}
interface Run {
  status: string;
  message?: string;
  generator?: string;
  templateReason?: string | null;
  storeNames?: string[];
  /** 009：店铺和平台（拼多多、淘宝、天猫） */
  stores?: Array<{ name: string; platformLabel: string }>;
  rebuildingStoreNames?: string[];
  findings?: Array<{ facts: Fact[] }>;
  report?: {
    summary: string;
    issues: Array<{ checkId: string; severity: string; title: string; explanation: string; suggestion: string; factKeys: string[] }>;
    insufficient: Array<{ checkId: string; storeName: string | null; reason: string }>;
    period: { from: string; to: string; compareFrom?: string; compareTo?: string };
    generatedAt: string;
  };
}

const PROGRESS: Record<string, string> = { QUEUED: '排队中…', GATHERING: '正在准备数据…', WRITING: '正在生成报告…' };
const SEVERITY: Record<string, [string, string]> = {
  HIGH: ['高风险', 'border-red-200 bg-red-50 text-red-800'],
  MEDIUM: ['中风险', 'border-amber-200 bg-amber-50 text-amber-800'],
  LOW: ['提示', 'border-gray-200 bg-gray-50 text-gray-700'],
};

function FactChip({ fact }: { fact: Fact }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-block">
      <button onClick={() => setOpen(!open)} className="rounded bg-white px-1.5 py-0.5 text-xs text-blue-700 ring-1 ring-blue-200 hover:bg-blue-50">
        <span className="text-gray-500">{fact.label}</span> {fact.text}
      </button>
      {open && (
        <span className="absolute left-0 z-10 mt-1 w-56 rounded border border-gray-200 bg-white p-2 text-xs text-gray-700 shadow">
          {fact.subject ? `${fact.subject.name} · ` : ''}
          {fact.label}：{fact.text}
        </span>
      )}
    </span>
  );
}

export function ReportView({ runId }: { runId: string }) {
  const [run, setRun] = useState<Run | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const r = await api<Run>(`/api/diagnosis/runs/${encodeURIComponent(runId)}`);
        if (stop) return;
        setRun(r);
        if (r.status in PROGRESS) setTimeout(() => void load(), 2000);
      } catch (e) {
        if (!stop) setErr(e instanceof Error ? e.message : '加载失败');
      }
    };
    void load();
    return () => {
      stop = true;
    };
  }, [runId]);

  if (err) return <p className="text-sm text-red-600">{err}</p>;
  if (!run) return <p className="text-sm text-gray-500">加载中…</p>;
  if (run.status in PROGRESS) return <p className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm">{PROGRESS[run.status]}（通常 1 分钟内完成）</p>;
  if (run.status === 'FAILED' || !run.report) return <p className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm">{run.message ?? '体检失败，请稍后重试'}</p>;

  const r = run.report;
  const facts = new Map((run.findings ?? []).flatMap((f) => f.facts.map((x) => [x.key, x] as const)));
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-gray-200 bg-white p-4">
        <p className="text-xs text-gray-500">
          {storeList(run.stores, run.storeNames)} · 统计期 {r.period.from}～{r.period.to}
          {r.period.compareFrom ? `，对比 ${r.period.compareFrom}～${r.period.compareTo}` : '（没有对比期）'} · 生成于 {new Date(r.generatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}
        </p>
        <p className="mt-2 text-lg font-semibold text-gray-900">{r.summary}</p>
        {run.generator === 'TEMPLATE' && <p className="mt-1 text-xs text-amber-700">本报告由模板生成{run.templateReason === 'LLM_UNAVAILABLE' ? '（大模型暂时不可用，本次不扣次数）' : ''}。</p>}
        {(run.rebuildingStoreNames?.length ?? 0) > 0 && <p className="mt-1 text-xs text-amber-700">{run.rebuildingStoreNames?.join('、')} 体检时正在重算利润，结果可能变化。</p>}
      </div>
      {r.issues.length === 0 && <p className="text-sm text-gray-500">没有发现需要处理的问题。</p>}
      {r.issues.map((i, n) => {
        const [label, color] = SEVERITY[i.severity] ?? SEVERITY.LOW!;
        return (
          <div key={n} className="rounded-lg border border-gray-200 bg-white p-4 text-sm shadow-xs">
            <p className="font-medium">
              <span className={`mr-2 rounded border px-1.5 py-0.5 text-xs ${color}`}>{label}</span>
              {i.title}
            </p>
            <p className="mt-2 text-gray-700">{i.explanation}</p>
            <p className="mt-2">
              <span className="text-gray-500">建议：</span>
              {i.suggestion}
            </p>
            {i.factKeys.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {i.factKeys.map((k) => {
                  const f = facts.get(k);
                  return f ? <FactChip key={k} fact={f} /> : null;
                })}
              </div>
            )}
          </div>
        );
      })}
      {r.insufficient.length > 0 && (
        <div className="rounded-lg border border-dashed border-gray-300 p-4 text-sm text-gray-600">
          <p className="font-medium">数据不足，未检查</p>
          <ul className="mt-1 list-disc pl-5">
            {r.insufficient.map((x, n) => (
              <li key={n}>{x.reason}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-gray-400">建议仅供参考，系统不会修改你在平台后台的任何设置。</p>
    </div>
  );
}
