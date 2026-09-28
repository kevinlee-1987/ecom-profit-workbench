'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, onCurrentStore, postJson } from '../../../lib/client.js';
import { NoStore } from '../../../components/NoStore.js';
import { tableBox, tableCls } from '../../../lib/ui.js';

interface CostView {
  id: string;
  keyType: 'MERCHANT_CODE' | 'SKU_ID' | 'PRODUCT_ID';
  keyValue: string;
  storeId: string | null;
  shared: boolean;
  affectsStores: number;
  unitCost: string;
  effectiveFrom: string;
  version: number;
  updatedBy: string;
}
interface Change {
  id: string;
  action: string;
  before: { unitCost?: string; effectiveFrom?: string } | null;
  after: { unitCost?: string; effectiveFrom?: string } | null;
  actorUserId: string;
  source: string;
  at: string;
}
type Dialog =
  | { kind: 'reprice'; base: CostView; ownStore: boolean }
  | { kind: 'correct'; base: CostView }
  | { kind: 'delete'; base: CostView; impact: { affectedOrders: number; dateFrom: string; dateTo: string | null; fallback: string } | null };

const KEY_LABEL = { MERCHANT_CODE: '商家编码', SKU_ID: 'SKU ID', PRODUCT_ID: '商品ID' } as const;
const fmtDate = (d: string) => (d === '1970-01-01' ? '全部历史' : d);
const fmtMoney = (s: string | undefined) => (s === undefined ? '—' : Number(s).toFixed(2));
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

/** 成本表（004 T031、T042）：列表、历史、调价、修正、删除 */
export default function CostsPage() {
  const [storeId, setStoreId] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; pageSize: number; items: CostView[] } | null>(null);
  const [hist, setHist] = useState<{ records: CostView[]; changes: Change[] } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [cost, setCost] = useState('');
  const [date, setDate] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => onCurrentStore(setStoreId), []);

  const load = useCallback(async () => {
    if (!storeId) return;
    const qs = new URLSearchParams({ storeId, page: String(page), ...(q ? { q } : {}) });
    setData(await api(`/api/costs/records?${qs}`));
  }, [storeId, page, q]);

  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.status === 409 && e.code === 'CONFLICT') setMsg('数据已被他人修改，已刷新，请重新操作');
    else setMsg(e instanceof Error ? e.message : '操作失败');
    void load();
  };

  const openHistory = async (r: CostView) => {
    setHist(await api(`/api/costs/records/${r.id}/history`));
  };

  const open = async (d: Dialog) => {
    setMsg('');
    setCost(d.kind === 'correct' ? Number(d.base.unitCost).toString() : '');
    setDate(d.kind === 'correct' ? d.base.effectiveFrom : today());
    if (d.kind === 'delete') {
      setDialog({ ...d, impact: await api(`/api/costs/records/${d.base.id}/impact`) });
    } else setDialog(d);
  };

  const submit = async () => {
    if (!dialog) return;
    try {
      const b = dialog.base;
      if (dialog.kind === 'reprice') {
        await postJson('/api/costs/records/reprice', {
          keyType: b.keyType,
          keyValue: b.keyValue,
          storeId: dialog.ownStore ? storeId : b.storeId,
          unitCost: cost,
          effectiveFrom: date,
        });
      } else if (dialog.kind === 'correct') {
        await postJson(`/api/costs/records/${b.id}`, { unitCost: cost, effectiveFrom: date, expectedVersion: b.version }, 'PATCH');
      } else {
        await api(`/api/costs/records/${b.id}?expectedVersion=${b.version}`, { method: 'DELETE' });
      }
      setDialog(null);
      setHist(null);
      await load();
    } catch (e) {
      setDialog(null);
      fail(e);
    }
  };

  if (!storeId) return <NoStore />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">成本表</h1>
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="搜索商家编码 / SKU ID / 商品ID"
          className="w-64 rounded border border-gray-300 px-2 py-1 text-sm"
        />
        <a href="/costs/import" className="ml-auto rounded bg-gray-900 px-3 py-1.5 text-sm text-white">
          批量导入
        </a>
      </div>
      {msg && <p className="rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">{msg}</p>}

      <div className={tableBox}>
        <table className={tableCls}>
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-3 py-2">键</th>
              <th className="px-3 py-2">范围</th>
              <th className="px-3 py-2">单件成本</th>
              <th className="px-3 py-2">生效日期</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {data?.items.map((r) => (
              <tr key={r.id} className="border-t border-gray-100">
                <td className="px-3 py-2">
                  <span className="text-gray-400">{KEY_LABEL[r.keyType]}</span> {r.keyValue}
                </td>
                <td className="px-3 py-2">{r.shared ? <span title="多店共用">共用 · 影响 {r.affectsStores} 个店铺</span> : '本店'}</td>
                <td className="px-3 py-2">{fmtMoney(r.unitCost)}</td>
                <td className="px-3 py-2">{fmtDate(r.effectiveFrom)}</td>
                <td className="space-x-3 px-3 py-2 text-right whitespace-nowrap">
                  <button className="text-gray-600 hover:underline" onClick={() => void openHistory(r)}>
                    历史
                  </button>
                  <button className="text-gray-600 hover:underline" onClick={() => void open({ kind: 'reprice', base: r, ownStore: false })}>
                    调价
                  </button>
                  {r.shared && (
                    <button className="text-gray-600 hover:underline" onClick={() => void open({ kind: 'reprice', base: r, ownStore: true })}>
                      为本店单独设置
                    </button>
                  )}
                  <button className="text-gray-600 hover:underline" onClick={() => void open({ kind: 'correct', base: r })}>
                    修正
                  </button>
                  <button className="text-red-600 hover:underline" onClick={() => void open({ kind: 'delete', base: r, impact: null })}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-10 text-center text-gray-600">
                  <p className="font-medium text-gray-800">还没有成本记录</p>
                  <p className="mt-1">没有成本的订单不计入利润。下载模板填好进货成本后批量导入，按商家编码、SKU、商品的顺序匹配。</p>
                  <div className="mt-3 flex justify-center gap-2">
                    <a href={`/api/costs/template?storeId=${encodeURIComponent(storeId)}`} className="rounded border border-gray-300 bg-white px-3 py-1.5 hover:bg-gray-50">
                      下载模板
                    </a>
                    <a href="/costs/import" className="rounded bg-gray-900 px-3 py-1.5 text-white">
                      批量导入
                    </a>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data && data.total > data.pageSize && (
        <div className="flex gap-3 text-sm">
          <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="disabled:opacity-40">
            上一页
          </button>
          <span>
            {page} / {Math.ceil(data.total / data.pageSize)}
          </span>
          <button disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)} className="disabled:opacity-40">
            下一页
          </button>
        </div>
      )}

      {hist && (
        <aside className="fixed inset-y-0 right-0 w-full max-w-md overflow-y-auto border-l border-gray-200 bg-white p-4 shadow-lg">
          <div className="mb-3 flex items-center">
            <h2 className="font-semibold">成本历史</h2>
            <button className="ml-auto text-sm text-gray-500" onClick={() => setHist(null)}>
              关闭
            </button>
          </div>
          <h3 className="mb-1 text-sm text-gray-500">当前记录</h3>
          <ul className="mb-4 space-y-1 text-sm">
            {hist.records.map((r) => (
              <li key={r.id}>
                {fmtDate(r.effectiveFrom)} 起：{fmtMoney(r.unitCost)} 元
              </li>
            ))}
          </ul>
          <h3 className="mb-1 text-sm text-gray-500">变更记录</h3>
          <ul className="space-y-2 text-sm">
            {[...hist.changes].reverse().map((c) => (
              <li key={c.id} className="border-t border-gray-100 pt-2">
                <div className="text-gray-500">
                  {c.at.slice(0, 16).replace('T', ' ')} · {c.actorUserId} · {c.source === 'IMPORT' ? '导入' : '在线'}
                </div>
                {c.action === 'CREATE' && `新增：${fmtDate(c.after?.effectiveFrom ?? '')} 起 ${fmtMoney(c.after?.unitCost)} 元`}
                {c.action === 'UPDATE' &&
                  `修正：${fmtDate(c.before?.effectiveFrom ?? '')} ${fmtMoney(c.before?.unitCost)} 元 → ${fmtDate(c.after?.effectiveFrom ?? '')} ${fmtMoney(c.after?.unitCost)} 元`}
                {c.action === 'DELETE' && `删除：${fmtDate(c.before?.effectiveFrom ?? '')} 起 ${fmtMoney(c.before?.unitCost)} 元`}
              </li>
            ))}
          </ul>
        </aside>
      )}

      {dialog && (
        <div className="fixed inset-0 flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-md space-y-3 rounded-lg bg-white p-5">
            <h2 className="font-semibold">
              {dialog.kind === 'reprice' ? (dialog.ownStore ? '为本店单独设置成本' : '调价') : dialog.kind === 'correct' ? '修正' : '删除成本记录'}
              <span className="ml-2 text-sm font-normal text-gray-500">{dialog.base.keyValue}</span>
            </h2>
            <p className="text-sm text-gray-600">
              {dialog.kind === 'reprice' &&
                (dialog.ownStore
                  ? '只对当前店铺生效，优先于多店共用的成本。'
                  : '进货价变了：从生效日期起按新成本计算，之前的订单不受影响。')}
              {dialog.kind === 'correct' && '之前录错了：直接修改这条记录，它生效期间内的历史订单都会按修正后的值重新计算利润。'}
              {dialog.kind === 'delete' &&
                dialog.impact &&
                `将影响 ${dialog.impact.affectedOrders} 笔订单（${fmtDate(dialog.impact.dateFrom)} 到 ${dialog.impact.dateTo ?? '现在'}），删除后${
                  dialog.impact.fallback === 'PREVIOUS_RECORD' ? '改用之前的成本' : '这些订单会变成「成本缺失」'
                }。`}
            </p>
            {dialog.kind !== 'delete' && (
              <div className="flex gap-3">
                <label className="text-sm">
                  单件成本
                  <input value={cost} onChange={(e) => setCost(e.target.value)} className="ml-2 w-24 rounded border border-gray-300 px-2 py-1" />
                </label>
                <label className="text-sm">
                  生效日期
                  <input type="date" value={date === '1970-01-01' ? '' : date} onChange={(e) => setDate(e.target.value || '1970-01-01')} className="ml-2 rounded border border-gray-300 px-2 py-1" />
                </label>
              </div>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <button onClick={() => setDialog(null)} className="rounded bg-gray-100 px-3 py-1.5 text-sm">
                取消
              </button>
              <button onClick={() => void submit()} className={`rounded px-3 py-1.5 text-sm text-white ${dialog.kind === 'delete' ? 'bg-red-600' : 'bg-gray-900'}`}>
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
