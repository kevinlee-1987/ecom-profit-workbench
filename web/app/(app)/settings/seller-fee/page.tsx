'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, onCurrentStore, postJson } from '../../../../lib/client.js';
import { pctToRatio, ratioToPct } from '../../../../lib/format.js';
import { NoStore } from '../../../../components/NoStore.js';

interface FeeRow {
  id: string;
  productId: string | null;
  waybillPerOrder: string | null;
  packagingPerUnit: string | null;
  returnRecoveryRatio: string | null;
  effectiveFrom: string;
  version: number;
  createdBy: string;
}
interface FeeState {
  configured: boolean;
  storeDefault: FeeRow | null;
  overrides: FeeRow[];
  history: FeeRow[];
}

const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const money = (s: string | null) => (s === null ? '沿用店铺默认' : `${Number(s).toFixed(2)} 元`);
const pct = (s: string | null) => (s === null ? '沿用店铺默认' : `${ratioToPct(s)}%`);
const fmtDate = (d: string) => (d === '1970-01-01' ? '全部历史' : d);

/** 面单、包材赠品、退货可回收比例（004 T039） */
export default function SellerFeePage() {
  const [storeId, setStoreId] = useState('');
  const [state, setState] = useState<FeeState | null>(null);
  const [msg, setMsg] = useState('');
  // 店铺默认
  const [waybill, setWaybill] = useState('');
  const [packaging, setPackaging] = useState('');
  const [recovery, setRecovery] = useState('');
  const [from, setFrom] = useState('');
  // 商品覆盖
  const [pid, setPid] = useState('');
  const [pWaybill, setPWaybill] = useState('');
  const [pPackaging, setPPackaging] = useState('');
  const [pRecovery, setPRecovery] = useState('');
  const [pFrom, setPFrom] = useState('');

  useEffect(() => onCurrentStore(setStoreId), []);

  const load = useCallback(async () => {
    if (!storeId) return;
    const s = await api<FeeState>(`/api/seller-fee?storeId=${encodeURIComponent(storeId)}`);
    setState(s);
    const d = s.storeDefault;
    setWaybill(d?.waybillPerOrder ? Number(d.waybillPerOrder).toString() : '');
    setPackaging(d?.packagingPerUnit ? Number(d.packagingPerUnit).toString() : '');
    setRecovery(ratioToPct(d?.returnRecoveryRatio ?? null) || '100');
    setFrom(d ? today() : '1970-01-01');
  }, [storeId]);

  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  const fail = (e: unknown) => setMsg(e instanceof ApiError ? e.message : '保存失败');

  /** 同一生效日期已有一行时，带上它的版本号表示修改那一行 */
  const versionAt = (productId: string | null, date: string) =>
    state?.history.find((h) => h.productId === productId && h.effectiveFrom === date)?.version;

  const saveDefault = async () => {
    setMsg('');
    const ratio = pctToRatio(recovery);
    if (ratio === null) return setMsg('退货可回收比例请填 0 到 100 之间的数字');
    try {
      await postJson(
        '/api/seller-fee/store-default',
        { storeId, waybillPerOrder: waybill, packagingPerUnit: packaging, returnRecoveryRatio: ratio, effectiveFrom: from, expectedVersion: versionAt(null, from) },
        'PUT',
      );
      setMsg('已保存，利润会按新设置重新计算');
      await load();
    } catch (e) {
      fail(e);
    }
  };

  const saveProduct = async () => {
    setMsg('');
    const id = pid.trim();
    if (!id) return setMsg('请填写商品ID');
    const ratio = pRecovery.trim() === '' ? null : pctToRatio(pRecovery);
    if (pRecovery.trim() !== '' && ratio === null) return setMsg('退货可回收比例请填 0 到 100 之间的数字');
    const date = pFrom || '1970-01-01';
    try {
      await postJson(
        `/api/seller-fee/products/${encodeURIComponent(id)}`,
        {
          storeId,
          waybillPerOrder: pWaybill.trim() || null,
          packagingPerUnit: pPackaging.trim() || null,
          returnRecoveryRatio: ratio,
          effectiveFrom: date,
          expectedVersion: versionAt(id, date),
        },
        'PUT',
      );
      setPid('');
      setPWaybill('');
      setPPackaging('');
      setPRecovery('');
      setPFrom('');
      await load();
    } catch (e) {
      fail(e);
    }
  };

  const removeProduct = async (r: FeeRow) => {
    if (!r.productId) return;
    try {
      await api(`/api/seller-fee/products/${encodeURIComponent(r.productId)}?storeId=${encodeURIComponent(storeId)}&expectedVersion=${r.version}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      fail(e);
      await load();
    }
  };

  if (!storeId) return <NoStore />;
  const input = 'w-24 rounded border border-gray-300 px-2 py-1';

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">面单、包材与退货</h1>
      {state && !state.configured && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">还没有设置：保存下面的店铺默认值后，利润才会扣除面单和包材（未设置时按 0 计算，利润偏高）。</p>
      )}
      {msg && <p className="rounded bg-gray-100 px-3 py-2 text-sm">{msg}</p>}

      <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
        <h2 className="font-medium">店铺默认值</h2>
        <p className="text-sm text-gray-600">大多数商品用这一套；个别商品不同的，在下面单独设置。</p>
        <div className="flex flex-wrap items-end gap-4 text-sm">
          <label>
            快递面单（元/单）
            <input className={`${input} ml-2`} value={waybill} onChange={(e) => setWaybill(e.target.value)} />
          </label>
          <label>
            包材赠品（元/件）
            <input className={`${input} ml-2`} value={packaging} onChange={(e) => setPackaging(e.target.value)} />
          </label>
          <label>
            退货可回收比例（%）
            <input className={`${input} ml-2`} value={recovery} onChange={(e) => setRecovery(e.target.value)} />
          </label>
          <label>
            生效日期
            <input type="date" className="ml-2 rounded border border-gray-300 px-2 py-1" value={from === '1970-01-01' ? '' : from} onChange={(e) => setFrom(e.target.value || '1970-01-01')} />
            <span className="ml-1 text-gray-400">{from === '1970-01-01' ? '（适用全部历史）' : ''}</span>
          </label>
          <button onClick={() => void saveDefault()} className="rounded bg-gray-900 px-3 py-1.5 text-white">
            保存
          </button>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
        <h2 className="font-medium">商品单独设置</h2>
        <p className="text-sm text-gray-600">只填需要不同的项，空着的沿用店铺默认值。</p>
        <div className="flex flex-wrap items-end gap-4 text-sm">
          <label>
            商品ID
            <input className="ml-2 w-36 rounded border border-gray-300 px-2 py-1" value={pid} onChange={(e) => setPid(e.target.value)} />
          </label>
          <label>
            面单
            <input className={`${input} ml-2`} value={pWaybill} onChange={(e) => setPWaybill(e.target.value)} />
          </label>
          <label>
            包材
            <input className={`${input} ml-2`} value={pPackaging} onChange={(e) => setPPackaging(e.target.value)} />
          </label>
          <label>
            可回收（%）
            <input className={`${input} ml-2`} value={pRecovery} onChange={(e) => setPRecovery(e.target.value)} />
          </label>
          <label>
            生效日期
            <input type="date" className="ml-2 rounded border border-gray-300 px-2 py-1" value={pFrom} onChange={(e) => setPFrom(e.target.value)} />
          </label>
          <button onClick={() => void saveProduct()} className="rounded bg-gray-900 px-3 py-1.5 text-white">
            保存
          </button>
        </div>
        <table className="min-w-full text-sm">
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-2 py-1">商品ID</th>
              <th className="px-2 py-1">面单</th>
              <th className="px-2 py-1">包材</th>
              <th className="px-2 py-1">可回收</th>
              <th className="px-2 py-1">生效日期</th>
              <th className="px-2 py-1" />
            </tr>
          </thead>
          <tbody>
            {state?.overrides.length === 0 && (
              <tr>
                <td colSpan={6} className="px-2 py-4 text-center text-gray-500">
                  还没有单独设置的商品，全部沿用店铺默认值
                </td>
              </tr>
            )}
            {state?.overrides.map((r) => (
              <tr key={r.id} className="border-t border-gray-100">
                <td className="px-2 py-1">{r.productId}</td>
                <td className="px-2 py-1">{money(r.waybillPerOrder)}</td>
                <td className="px-2 py-1">{money(r.packagingPerUnit)}</td>
                <td className="px-2 py-1">{pct(r.returnRecoveryRatio)}</td>
                <td className="px-2 py-1">{fmtDate(r.effectiveFrom)}</td>
                <td className="px-2 py-1 text-right">
                  <button className="text-red-600 hover:underline" onClick={() => void removeProduct(r)}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
        <h2 className="mb-2 font-medium">历史</h2>
        {state?.history.length === 0 && <p className="text-sm text-gray-500">还没有设置记录。每次保存都会在这里留一条，按生效日期计算利润。</p>}
        <ul className="space-y-1 text-sm text-gray-700">
          {state?.history.map((h) => (
            <li key={h.id}>
              {fmtDate(h.effectiveFrom)} 起 · {h.productId ? `商品 ${h.productId}` : '店铺默认'}：面单 {money(h.waybillPerOrder)}，包材 {money(h.packagingPerUnit)}，可回收{' '}
              {pct(h.returnRecoveryRatio)}（{h.createdBy}）
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
