'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, postJson } from '../../../lib/client.js';
import { LlmProvidersTab } from './LlmProvidersTab.js';
import { PlansTab } from './PlansTab.js';

type Tenant = { id: string; name: string; status: string; createdAt: string; ownerUserId: string; ownerPhone: string | null; ownerStatus: string | null; planCode: string | null; storeCount: number };
type Audit = { id: string; tenantId: string | null; actorType: string; actorId: string; action: string; targetType: string; targetId: string; reason: string | null; at: string };

const PLANS = ['BETA', 'FREE', 'PAID_1', 'PAID_2', 'PAID_3'];
const TABS = [
  ['tenants', '租户'],
  ['links', '登录链接'],
  ['transfers', '店铺转移'],
  ['llm', '模型配置'],
  ['plans', '套餐配置'],
  ['audit', '审计日志'],
] as const;
type Tab = (typeof TABS)[number][0];

const input = 'rounded border border-gray-300 px-2 py-1 text-sm';
const btn = 'rounded bg-gray-900 px-3 py-1 text-sm text-white disabled:opacity-50';

/** 运营后台（001 T055）：只看租户基本信息与套餐，不看经营数据；每个操作都要填原因并写审计 */
export default function AdminPage() {
  const [tab, setTab] = useState<Tab>('tenants');
  const [msg, setMsg] = useState('');
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '操作失败');
    }
  };
  const logout = async () => {
    await postJson('/api/admin/auth/logout', {});
    window.location.href = '/admin/login';
  };

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">运营后台</h1>
        <button onClick={() => void logout()} className="text-sm text-gray-600 underline">
          退出
        </button>
      </header>
      <nav className="flex gap-2 border-b border-gray-200">
        {TABS.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3 py-2 text-sm ${tab === k ? 'border-b-2 border-gray-900 font-medium' : 'text-gray-500'}`}>
            {label}
          </button>
        ))}
      </nav>
      {msg && <p className="rounded bg-gray-50 px-3 py-2 text-sm">{msg}</p>}
      {tab === 'tenants' && <Tenants run={run} />}
      {tab === 'links' && <Links run={run} />}
      {tab === 'transfers' && <Transfers run={run} />}
      {tab === 'llm' && <LlmProvidersTab run={run} />}
      {tab === 'plans' && <PlansTab run={run} />}
      {tab === 'audit' && <AuditLogs />}
    </main>
  );
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

function Tenants({ run }: { run: Run }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Tenant[]>([]);
  const load = useCallback(async () => setItems((await api<{ items: Tenant[] }>(`/api/admin/tenants?q=${encodeURIComponent(q)}`)).items), [q]);
  useEffect(() => {
    void load();
  }, []);

  const changePlan = (t: Tenant, planCode: string) => {
    const reason = window.prompt(`把「${t.name}」的套餐改为 ${planCode}，原因：`);
    if (!reason) return;
    void run(async () => {
      await postJson(`/api/admin/tenants/${t.id}/plan`, { planCode, reason }, 'PUT');
      await load();
    }, '套餐已修改');
  };
  const toggleOwner = (t: Tenant) => {
    const enable = t.ownerStatus === 'DISABLED';
    const reason = window.prompt(`${enable ? '启用' : '停用'}「${t.name}」的所有者账号，原因：`);
    if (!reason) return;
    void run(async () => {
      await postJson(`/api/admin/users/${t.ownerUserId}/${enable ? 'enable' : 'disable'}`, { reason });
      await load();
    }, enable ? '已启用' : '已停用，该用户的全部会话和插件令牌已失效');
  };

  return (
    <section className="space-y-3">
      <div className="flex gap-2">
        <input className={input} placeholder="按租户名称搜索" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={btn} onClick={() => void load()}>
          搜索
        </button>
      </div>
      <table className="w-full text-left text-sm">
        <thead className="text-gray-500">
          <tr>
            <th className="py-1">租户</th>
            <th>ID</th>
            <th>所有者</th>
            <th>店铺数</th>
            <th>套餐</th>
            <th>创建时间</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((t) => (
            <tr key={t.id} className="border-t border-gray-100">
              <td className="py-1">
                {t.name}
                {t.status !== 'ACTIVE' && <span className="ml-1 text-xs text-red-600">{t.status}</span>}
              </td>
              <td className="font-mono text-xs text-gray-500">{t.id}</td>
              <td>
                {t.ownerPhone ?? '—'}
                {t.ownerStatus === 'DISABLED' && <span className="ml-1 text-xs text-red-600">已停用</span>}
              </td>
              <td>{t.storeCount}</td>
              <td>
                <select className={input} value={t.planCode ?? ''} onChange={(e) => changePlan(t, e.target.value)}>
                  {PLANS.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </td>
              <td>{t.createdAt.slice(0, 10)}</td>
              <td>
                <button className="text-sm text-blue-700 underline" onClick={() => toggleOwner(t)}>
                  {t.ownerStatus === 'DISABLED' ? '启用所有者' : '停用所有者'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Links({ run }: { run: Run }) {
  const [phone, setPhone] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [consent, setConsent] = useState(false);
  const [url, setUrl] = useState('');
  const issue = () =>
    void run(async () => {
      const r = await postJson<{ url: string; expiresAt: string }>('/api/admin/login-links', { phone, tenantName: tenantName || undefined, consentConfirmed: consent });
      setUrl(r.url);
    }, '链接已生成，只显示这一次，请直接发给对方');

  return (
    <section className="max-w-lg space-y-3">
      <p className="text-sm text-gray-600">内测期帮卖家开通账号用。对方打开链接、自己勾选同意协议后才会登录；链接一次有效。</p>
      <input className={`${input} w-full`} placeholder="对方手机号" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <input className={`${input} w-full`} placeholder="新租户名称（可选，新用户才用）" value={tenantName} onChange={(e) => setTenantName(e.target.value)} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        已与对方线下沟通并取得同意
      </label>
      <button className={btn} disabled={!phone || !consent} onClick={issue}>
        生成链接
      </button>
      {url && <p className="break-all rounded bg-yellow-50 p-2 font-mono text-xs">{url}</p>}
    </section>
  );
}

function Transfers({ run }: { run: Run }) {
  // 平台选项来自服务端的平台注册表（009），不在页面里写死
  const [options, setOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [platform, setPlatform] = useState('');
  useEffect(() => {
    api<{ platforms: Array<{ value: string; label: string }> }>('/api/admin/store-transfers')
      .then((r) => {
        setOptions(r.platforms);
        setPlatform((cur) => cur || (r.platforms[0]?.value ?? ''));
      })
      .catch(() => undefined);
  }, []);
  const [platformStoreId, setStoreId] = useState('');
  const [toTenantId, setTo] = useState('');
  const [reason, setReason] = useState('');
  const submit = () =>
    void run(() => postJson('/api/admin/store-transfers', { platform, platformStoreId, toTenantId, reason }), '已批准转移，原租户会收到通知');
  return (
    <section className="max-w-lg space-y-3">
      <p className="text-sm text-gray-600">冷却期内的店铺转移需要运营方核实后批准（店铺归属以卖家在平台后台的登录为准）。</p>
      <select className={`${input} w-full`} aria-label="平台" value={platform} onChange={(e) => setPlatform(e.target.value)}>
        {options.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
      <input className={`${input} w-full`} placeholder="平台店铺 ID" value={platformStoreId} onChange={(e) => setStoreId(e.target.value)} />
      <input className={`${input} w-full`} placeholder="转入的租户 ID" value={toTenantId} onChange={(e) => setTo(e.target.value)} />
      <input className={`${input} w-full`} placeholder="原因（必填）" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className={btn} disabled={!platform || !platformStoreId || !toTenantId || !reason} onClick={submit}>
        批准转移
      </button>
    </section>
  );
}

function AuditLogs() {
  const [f, setF] = useState({ tenantId: '', action: '', from: '', to: '' });
  const [items, setItems] = useState<Audit[]>([]);
  const [err, setErr] = useState('');
  const load = async () => {
    setErr('');
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    try {
      setItems((await api<{ items: Audit[] }>(`/api/admin/audit-logs?${qs.toString()}`)).items);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '查询失败');
    }
  };
  useEffect(() => {
    void load();
  }, []);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <input className={input} placeholder="租户 ID" value={f.tenantId} onChange={(e) => setF({ ...f, tenantId: e.target.value })} />
        <input className={input} placeholder="动作，如 plan.set" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} />
        <input className={input} type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        <input className={input} type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        <button className={btn} onClick={() => void load()}>
          查询
        </button>
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <table className="w-full text-left text-sm">
        <thead className="text-gray-500">
          <tr>
            <th className="py-1">时间</th>
            <th>租户</th>
            <th>操作者</th>
            <th>动作</th>
            <th>对象</th>
            <th>原因</th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => (
            <tr key={a.id} className="border-t border-gray-100">
              <td className="py-1 whitespace-nowrap">{new Date(a.at).toLocaleString('zh-CN')}</td>
              <td className="font-mono text-xs">{a.tenantId ?? '—'}</td>
              <td className="text-xs">
                {a.actorType === 'OPERATOR' ? '运营方' : a.actorType === 'USER' ? '用户' : '系统'} {a.actorId.slice(0, 8)}
              </td>
              <td>{a.action}</td>
              <td className="text-xs">
                {a.targetType} {a.targetId.slice(0, 12)}
              </td>
              <td>{a.reason ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
