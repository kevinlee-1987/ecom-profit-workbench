'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, postJson } from '../../../lib/client.js';

/**
 * 套餐配置（008 US2，contracts/admin-api.md 第 2 节）：每个套餐一张卡片；保存前先 dryRun，
 * 店铺上限调低会让部分租户超出时提示并确认；每次保存填写原因；并发冲突时提示刷新。
 */
type LimitKey = 'maxStores' | 'visibleDays' | 'aiDiagnosisPerMonth' | 'autoDiagnosisPerWeek' | 'rebuildPerMonth' | 'uploadsPerHourPerStore';
type Limits = Record<LimitKey, number | null>;
interface Plan {
  code: string;
  name: string;
  limits: Limits;
  tenantCount: number;
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

/** 与服务端校验一致（server/src/admin-config/plan-limits.ts）；「不限」只对部分项开放 */
const FIELDS: Array<{ key: LimitKey; label: string; unit: string; unlimited: boolean }> = [
  { key: 'maxStores', label: '店铺数上限', unit: '家', unlimited: true },
  { key: 'visibleDays', label: '可查看天数', unit: '天', unlimited: true },
  { key: 'aiDiagnosisPerMonth', label: '每月手动体检', unit: '次', unlimited: true },
  { key: 'autoDiagnosisPerWeek', label: '每周自动体检', unit: '次', unlimited: false },
  { key: 'rebuildPerMonth', label: '每月全量重算', unit: '次', unlimited: true },
  { key: 'uploadsPerHourPerStore', label: '每店每小时上传', unit: '次', unlimited: false },
];

const input = 'w-24 rounded border border-gray-300 px-2 py-1 text-sm disabled:bg-gray-50 disabled:text-gray-400';
const btn = 'rounded bg-gray-900 px-3 py-1 text-sm text-white disabled:opacity-50';

function PlanCard({ plan, version, run, reload }: { plan: Plan; version: number; run: Run; reload: () => Promise<void> }) {
  const [name, setName] = useState(plan.name);
  const [limits, setLimits] = useState<Limits>(plan.limits);
  // 输入框里的文字（允许暂时为空）；「不限」时对应的值为 null
  const [text, setText] = useState<Record<LimitKey, string>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, plan.limits[f.key] === null ? '' : String(plan.limits[f.key])])) as Record<LimitKey, string>);
  const dirty = name !== plan.name || FIELDS.some((f) => limits[f.key] !== plan.limits[f.key]);

  const setValue = (key: LimitKey, raw: string) => {
    setText({ ...text, [key]: raw });
    setLimits({ ...limits, [key]: raw.trim() === '' ? Number.NaN : Math.trunc(Number(raw)) });
  };
  const setUnlimited = (key: LimitKey, on: boolean) => {
    setLimits({ ...limits, [key]: on ? null : text[key]?.trim() ? Math.trunc(Number(text[key])) : Number.NaN });
  };

  const save = async () => {
    // 空输入框是 NaN，而 JSON 会把 NaN 写成 null（即「不限」），必须在发送前拦下
    const blank = FIELDS.filter((f) => limits[f.key] !== null && !Number.isFinite(limits[f.key]));
    if (blank.length > 0) {
      await run(async () => {
        throw new Error(`请填写：${blank.map((f) => f.label).join('、')}（或勾选「不限」）`);
      }, '');
      return;
    }
    const reason = window.prompt(`修改「${plan.name}」的额度，原因：`);
    if (!reason) return;
    await run(async () => {
      try {
        const body = { name, limits, expectedVersion: version, reason };
        const dry = await postJson<{ overLimitTenants: number }>(`/api/admin/plans/${plan.code}`, { ...body, dryRun: true }, 'PUT');
        if (dry.overLimitTenants > 0 && !window.confirm(`有 ${dry.overLimitTenants} 个租户的店铺数将超出新上限，超出的店铺会暂停同步，由所有者选择保留哪些店铺。确定保存吗？`)) throw new Error('已取消');
        await postJson(`/api/admin/plans/${plan.code}`, body, 'PUT');
      } finally {
        await reload();
      }
    }, `「${name}」已保存，立即生效`);
  };

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="font-mono text-xs text-gray-500">{plan.code}</span>
          <input className="rounded border border-gray-300 px-2 py-1 text-sm font-medium" maxLength={20} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <span className="text-xs text-gray-500">{plan.tenantCount} 个租户使用中</span>
      </div>
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {FIELDS.map((f) => {
          const unlimited = limits[f.key] === null;
          return (
            <div key={f.key} className="flex items-center gap-2 text-sm">
              <span className="w-28 text-gray-600">{f.label}</span>
              <input className={input} inputMode="numeric" disabled={unlimited} value={unlimited ? '' : text[f.key]} onChange={(e) => setValue(f.key, e.target.value)} />
              <span className="text-gray-500">{f.unit}</span>
              {f.unlimited && (
                <label className="flex items-center gap-1 text-xs text-gray-600">
                  <input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(f.key, e.target.checked)} />
                  不限
                </label>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-3">
        <button className={btn} disabled={!dirty} onClick={() => void save()}>
          保存
        </button>
        {dirty && <span className="text-xs text-amber-700">有未保存的修改</span>}
      </div>
    </div>
  );
}

export function PlansTab({ run }: { run: Run }) {
  const [data, setData] = useState<{ version: number; items: Plan[] } | null>(null);
  const load = useCallback(async () => setData(await api<{ version: number; items: Plan[] }>('/api/admin/plans')), []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return <p className="text-sm text-gray-500">加载中…</p>;
  return (
    <section className="space-y-3">
      <p className="text-sm text-gray-600">修改后立即对使用该套餐的所有租户生效；已用掉的次数不重置。单个租户的套餐在「租户」标签中调整。</p>
      {data.items.map((p) => (
        // version 变化后重建卡片，丢弃已保存的草稿
        <PlanCard key={`${p.code}-${data.version}`} plan={p} version={data.version} run={run} reload={load} />
      ))}
    </section>
  );
}
