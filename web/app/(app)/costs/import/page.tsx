'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, onCurrentStore, postJson } from '../../../../lib/client.js';
import { NoStore } from '../../../../components/NoStore.js';

type Status = 'PARSING' | 'FORMAT_REJECTED' | 'FAILED' | 'PREVIEW_READY' | 'COMMITTING' | 'COMMITTED' | 'STALE' | 'CANCELLED' | 'EXPIRED';
interface Batch {
  batchId: string;
  status: Status;
  counts: { new?: number; changed?: number; unchanged?: number; error?: number; warning?: number };
  missingColumns: string[];
  expiresAt: string | null;
}
interface Row {
  sheet: 'SKU' | 'PRODUCT';
  rowNumber: number;
  action: string;
  keyType: string | null;
  keyValue: string | null;
  shared: boolean;
  dateRule: string | null;
  effectiveFrom: string | null;
  previousUnitCost: string | null;
  unitCost: string | null;
  errors: Array<{ message: string }>;
  warnings: Array<{ message: string }>;
  productName: string | null;
  skuSpec: string | null;
}

const TABS = [
  { action: 'NEW', label: '新增', key: 'new' },
  { action: 'CHANGED', label: '变更', key: 'changed' },
  { action: 'UNCHANGED', label: '未变', key: 'unchanged' },
  { action: 'ERROR', label: '出错', key: 'error' },
] as const;

const DATE_RULE: Record<string, string> = {
  EXPLICIT: '按填写的日期',
  FIRST_ALL_HISTORY: '适用全部历史',
  REPRICE_TODAY: '今天调价',
};

const STATUS_TEXT: Record<Status, string> = {
  PARSING: '正在校验…',
  FORMAT_REJECTED: '文件格式不对',
  FAILED: '处理失败，请重新上传',
  PREVIEW_READY: '请核对预览，确认后才会导入',
  COMMITTING: '正在导入…',
  COMMITTED: '导入完成，利润会按新成本自动重算',
  STALE: '预览之后成本已被他人修改，没有导入任何数据，请重新上传预览',
  CANCELLED: '已取消',
  EXPIRED: '预览已超过 24 小时，请重新上传',
};

const money = (s: string | null) => (s === null ? '—' : Number(s).toFixed(2));

/** 成本导入页（004 T025）：下载模板 → 上传 → 预览 → 确认或取消 */
export default function CostImportPage() {
  const [storeId, setStoreId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState<'SKU' | 'PRODUCT'>('SKU');
  const [batch, setBatch] = useState<Batch | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]['action']>('NEW');
  const [rows, setRows] = useState<{ total: number; page: number; pageSize: number; items: Row[] } | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => onCurrentStore(setStoreId), []);

  const loadBatch = useCallback(async (id: string) => {
    const b = await api<Batch>(`/api/costs/imports/${id}`);
    setBatch(b);
    return b;
  }, []);

  // 处理中时每秒轮询一次
  useEffect(() => {
    if (!batch || (batch.status !== 'PARSING' && batch.status !== 'COMMITTING')) return;
    const t = setTimeout(() => void loadBatch(batch.batchId).catch((e: Error) => setError(e.message)), 1000);
    return () => clearTimeout(t);
  }, [batch, loadBatch]);

  useEffect(() => {
    if (!batch || batch.status !== 'PREVIEW_READY') return;
    api<{ total: number; page: number; pageSize: number; items: Row[] }>(`/api/costs/imports/${batch.batchId}/rows?action=${tab}&page=${page}`)
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  }, [batch, tab, page]);

  const upload = async () => {
    if (!file || !storeId) return;
    setError('');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('storeId', storeId);
      if (/\.csv$/i.test(file.name)) fd.append('sheet', sheet);
      fd.append('file', file);
      const { batchId } = await api<{ batchId: string }>('/api/costs/imports', { method: 'POST', body: fd });
      setRows(null);
      setPage(1);
      setTab('NEW');
      await loadBatch(batchId);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '上传失败');
    } finally {
      setBusy(false);
    }
  };

  const act = async (what: 'confirm' | 'cancel') => {
    if (!batch) return;
    setError('');
    setBusy(true);
    try {
      await postJson(`/api/costs/imports/${batch.batchId}/${what}`, what === 'confirm' ? { mode: 'ALL_VALID_ROWS' } : {});
      await loadBatch(batch.batchId);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '操作失败');
      await loadBatch(batch.batchId).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  if (!storeId) return <NoStore />;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">导入成本</h1>

      <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
        <p className="text-sm text-gray-600">
          1. 下载模板（已预填本店卖过的商品和当前成本）→ 2. 填写「单件成本」，生效日期可以不填 → 3. 上传后核对预览，确认才会导入。
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <a className="rounded bg-gray-100 px-3 py-1.5 text-sm hover:bg-gray-200" href={`/api/costs/template?storeId=${encodeURIComponent(storeId)}`}>
            下载模板
          </a>
          <input type="file" accept=".xlsx,.csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm text-gray-600 file:mr-3 file:cursor-pointer file:rounded file:border file:border-gray-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:text-gray-800 hover:file:bg-gray-50" />
          {file && /\.csv$/i.test(file.name) && (
            <select value={sheet} onChange={(e) => setSheet(e.target.value as 'SKU' | 'PRODUCT')} className="rounded border border-gray-300 px-2 py-1 text-sm">
              <option value="SKU">按 SKU</option>
              <option value="PRODUCT">按商品</option>
            </select>
          )}
          <button disabled={!file || busy} onClick={() => void upload()} className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-40">
            上传并预览
          </button>
        </div>
      </section>

      {error && <p className="rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {batch && (
        <section className="space-y-4 rounded-lg border border-gray-200 bg-white p-4">
          <p className="text-sm font-medium">{STATUS_TEXT[batch.status]}</p>
          {batch.status === 'FORMAT_REJECTED' && (
            <ul className="list-disc pl-5 text-sm text-red-700">
              {batch.missingColumns.map((m) => (
                <li key={m}>缺少：{m}</li>
              ))}
            </ul>
          )}
          {batch.status === 'PREVIEW_READY' && (
            <>
              <div className="flex flex-wrap gap-2">
                {TABS.map((t) => (
                  <button
                    key={t.action}
                    onClick={() => {
                      setTab(t.action);
                      setPage(1);
                    }}
                    className={`rounded px-3 py-1 text-sm ${tab === t.action ? 'bg-gray-900 text-white' : 'bg-gray-100'}`}
                  >
                    {t.label} {batch.counts[t.key] ?? 0}
                  </button>
                ))}
                {(batch.counts.warning ?? 0) > 0 && <span className="self-center text-sm text-amber-700">有 {batch.counts.warning} 行需要留意</span>}
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead className="text-left text-gray-500">
                    <tr>
                      <th className="px-2 py-1">行</th>
                      <th className="px-2 py-1">商品</th>
                      <th className="px-2 py-1">键</th>
                      <th className="px-2 py-1">范围</th>
                      <th className="px-2 py-1">原成本</th>
                      <th className="px-2 py-1">新成本</th>
                      <th className="px-2 py-1">生效日期</th>
                      <th className="px-2 py-1">说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows?.items.map((r) => (
                      <tr key={`${r.sheet}-${r.rowNumber}`} className="border-t border-gray-100 align-top">
                        <td className="px-2 py-1 whitespace-nowrap">{r.sheet === 'SKU' ? '按 SKU' : '按商品'} 第 {r.rowNumber} 行</td>
                        <td className="px-2 py-1">
                          {r.productName ?? ''} {r.skuSpec ?? ''}
                        </td>
                        <td className="px-2 py-1">{r.keyValue ?? '—'}</td>
                        <td className="px-2 py-1">{r.keyType ? (r.shared ? '全部店铺' : '仅本店') : '—'}</td>
                        <td className="px-2 py-1">{money(r.previousUnitCost)}</td>
                        <td className="px-2 py-1">{money(r.unitCost)}</td>
                        <td className="px-2 py-1 whitespace-nowrap">
                          {r.effectiveFrom === '1970-01-01' ? '全部历史' : (r.effectiveFrom ?? '—')}
                          {r.dateRule && <span className="ml-1 text-gray-400">（{DATE_RULE[r.dateRule]}）</span>}
                        </td>
                        <td className="px-2 py-1">
                          {r.errors.map((e) => (
                            <div key={e.message} className="text-red-700">
                              {e.message}
                            </div>
                          ))}
                          {r.warnings.map((w) => (
                            <div key={w.message} className="text-amber-700">
                              {w.message}
                            </div>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows && rows.total > rows.pageSize && (
                <div className="flex gap-2 text-sm">
                  <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="disabled:opacity-40">
                    上一页
                  </button>
                  <span>
                    {page} / {Math.ceil(rows.total / rows.pageSize)}
                  </span>
                  <button disabled={page * rows.pageSize >= rows.total} onClick={() => setPage(page + 1)} className="disabled:opacity-40">
                    下一页
                  </button>
                </div>
              )}
              <div className="flex gap-3">
                <button disabled={busy} onClick={() => void act('confirm')} className="rounded bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-40">
                  确认导入（只导入正确的行）
                </button>
                <button disabled={busy} onClick={() => void act('cancel')} className="rounded bg-gray-100 px-3 py-1.5 text-sm">
                  全部取消
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
