'use client';

import { useEffect, useState } from 'react';
import { ApiError, api, postJson } from '../../../../lib/client.js';

interface Me {
  user: { nickname: string; phoneMasked: string; wechatBound: boolean };
}

const input = 'rounded border border-gray-300 px-3 py-2 text-sm';
const btn = 'rounded bg-gray-900 px-3 py-2 text-sm text-white disabled:opacity-50';
const ghost = 'shrink-0 rounded bg-gray-100 px-3 py-2 text-sm disabled:opacity-50';

/** 账号设置（001 T056、FR-006）：昵称、更换手机号、微信绑定、注销账号 */
export default function AccountPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => void api<Me>('/api/me').then(setMe);
  useEffect(() => {
    load();
    if (new URLSearchParams(window.location.search).get('wechat') === 'bound') setMsg('微信已绑定');
  }, []);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '操作失败');
    }
  };

  if (!me) return <p className="text-sm text-gray-500">加载中…</p>;
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-xl font-semibold">账号设置</h1>
      {msg && <p className="rounded bg-gray-50 px-3 py-2 text-sm">{msg}</p>}
      <Nickname current={me.user.nickname} run={run} />
      <PhoneChange current={me.user.phoneMasked} run={run} />
      <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
        <h2 className="font-medium">微信</h2>
        {me.user.wechatBound ? (
          <div className="flex items-center gap-3 text-sm">
            <span>已绑定</span>
            <button className={ghost} onClick={() => void run(() => postJson('/api/me/wechat/unbind', {}), '已解绑微信')}>
              解绑
            </button>
          </div>
        ) : (
          <a href="/api/me/wechat/bind" className="text-sm text-blue-700 underline">
            扫码绑定微信
          </a>
        )}
      </section>
      <DeleteAccount />
    </div>
  );
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

function Nickname({ current, run }: { current: string; run: Run }) {
  const [v, setV] = useState(current);
  return (
    <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
      <h2 className="font-medium">昵称</h2>
      <div className="flex gap-2">
        <input className={input} maxLength={30} value={v} onChange={(e) => setV(e.target.value)} />
        <button className={btn} disabled={!v.trim() || v === current} onClick={() => void run(() => postJson('/api/me', { nickname: v }, 'PATCH'), '昵称已保存')}>
          保存
        </button>
      </div>
    </section>
  );
}

function PhoneChange({ current, run }: { current: string; run: Run }) {
  const [oldCode, setOldCode] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newCode, setNewCode] = useState('');
  const change = async () => {
    await postJson('/api/me/phone/change', { oldCode, newPhone, newCode });
    window.location.href = '/login';
  };
  return (
    <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
      <h2 className="font-medium">更换手机号</h2>
      <p className="text-sm text-gray-600">当前手机号 {current}。更换后所有设备都需要重新登录。</p>
      <div className="flex gap-2">
        <input className={input} inputMode="numeric" placeholder="当前手机号的验证码" value={oldCode} onChange={(e) => setOldCode(e.target.value)} />
        <button className={ghost} onClick={() => void run(() => postJson('/api/me/phone/send-code', {}), '验证码已发送到当前手机号')}>
          获取验证码
        </button>
      </div>
      <div className="flex gap-2">
        <input className={input} inputMode="numeric" placeholder="新手机号" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
        <input className={input} inputMode="numeric" placeholder="新手机号的验证码" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
        <button className={ghost} disabled={!newPhone} onClick={() => void run(() => postJson('/api/auth/otp/send', { phone: newPhone }), '验证码已发送到新手机号')}>
          获取
        </button>
      </div>
      <button className={btn} disabled={oldCode.length !== 6 || newCode.length !== 6 || !newPhone} onClick={() => void run(change, '')}>
        确认更换
      </button>
    </section>
  );
}

function DeleteAccount() {
  const [msg, setMsg] = useState('');
  const del = async () => {
    if (!window.confirm('注销后无法恢复，确定注销账号吗？')) return;
    setMsg('');
    try {
      await postJson('/api/me/delete', {});
      window.location.href = '/login';
    } catch (e) {
      if (e instanceof ApiError && e.code === 'OWNS_TENANT') setMsg('你还是某些租户的所有者，请先在「成员」页转让所有权，或在「套餐」页注销租户。');
      else setMsg(e instanceof Error ? e.message : '注销失败');
    }
  };
  return (
    <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
      <h2 className="font-medium text-red-700">注销账号</h2>
      <button className="rounded border border-red-300 px-3 py-2 text-sm text-red-700" onClick={() => void del()}>
        注销账号
      </button>
      {msg && <p className="text-sm text-red-600">{msg}</p>}
    </section>
  );
}
