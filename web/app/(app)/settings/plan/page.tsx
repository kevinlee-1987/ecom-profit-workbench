'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, postJson } from '../../../../lib/client.js';

interface PlanInfo {
  plan: { code: string; name: string };
  limits: { maxStores: number | null; visibleDays: number | null; aiDiagnosisPerMonth: number | null; rebuildPerMonth: number | null };
  usage: { resetAt: string; aiDiagnosis: number; rebuild: number; activeStores: number; syncingStores: number };
  visibleFrom: string | null;
}
interface StoreView {
  storeId: string;
  name: string;
  status: string;
  syncEnabled: boolean;
}

const lim = (n: number | null) => (n === null ? '不限' : String(n));

/** 套餐与用量（001 T048）：降级后在这里选择保留同步的店铺 */
export default function PlanPage() {
  const [info, setInfo] = useState<PlanInfo | null>(null);
  const [stores, setStores] = useState<StoreView[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    const [p, s] = await Promise.all([api<PlanInfo>('/api/tenants/current/plan'), api<{ items: StoreView[] }>('/api/stores')]);
    setInfo(p);
    const active = s.items.filter((x) => x.status === 'ACTIVE');
    setStores(active);
    setChosen(active.filter((x) => x.syncEnabled).map((x) => x.storeId));
  }, []);
  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  if (!info) return <p className="text-sm text-gray-600">{msg || '加载中…'}</p>;
  const over = info.limits.maxStores !== null && info.usage.activeStores > info.limits.maxStores;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">套餐与用量</h1>
      {msg && <p className="rounded bg-gray-100 px-3 py-2 text-sm">{msg}</p>}
      <section className="grid gap-3 rounded-lg border border-gray-200 bg-white p-4 text-sm sm:grid-cols-2">
        <div>当前套餐：<b>{info.plan.name}</b></div>
        <div>
          店铺：{info.usage.activeStores} / {lim(info.limits.maxStores)}（同步中 {info.usage.syncingStores}）
        </div>
        <div>可查看的数据：{info.visibleFrom ? `${info.visibleFrom} 起（近 ${info.limits.visibleDays} 天）` : '全部'}</div>
        <div>
          本月 AI 体检：{info.usage.aiDiagnosis} / {lim(info.limits.aiDiagnosisPerMonth)}；全量重算：{info.usage.rebuild} / {lim(info.limits.rebuildPerMonth)}（{info.usage.resetAt} 重置）
        </div>
        <div className="text-gray-500 sm:col-span-2">升级套餐请联系客服；内测期间免费。</div>
      </section>

      {over && (
        <section className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
          <p>当前套餐最多同步 {info.limits.maxStores} 家店铺，请选择保留同步的店铺（其余店铺暂停同步，数据保留）：</p>
          {stores.map((s) => (
            <label key={s.storeId} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(s.storeId)}
                onChange={(e) => setChosen(e.target.checked ? [...chosen, s.storeId] : chosen.filter((x) => x !== s.storeId))}
              />
              {s.name}
            </label>
          ))}
          <button
            onClick={() =>
              void postJson('/api/stores/sync-selection', { storeIds: chosen })
                .then(() => (setMsg('已保存'), load()))
                .catch((e: unknown) => setMsg(e instanceof ApiError ? e.message : '保存失败'))
            }
            className="rounded bg-gray-900 px-3 py-1.5 text-white"
          >
            保存选择
          </button>
        </section>
      )}

      <section className="space-y-2 rounded-lg border border-red-200 p-4 text-sm">
        <h2 className="font-medium text-red-700">注销租户</h2>
        <p className="text-gray-600">只有所有者可以操作。注销后立即停止查看和同步，30 天后永久删除全部店铺数据、成本和利润结果；30 天内可以撤销。</p>
        <button
          onClick={() => {
            if (!window.confirm('确定注销当前租户吗？30 天后数据将永久删除。')) return;
            void postJson('/api/tenants/current/delete', {})
              .then(() => window.location.reload())
              .catch((e: unknown) => setMsg(e instanceof ApiError ? e.message : '操作失败'));
          }}
          className="rounded border border-red-300 px-3 py-1.5 text-red-700"
        >
          注销租户
        </button>
      </section>
    </div>
  );
}
