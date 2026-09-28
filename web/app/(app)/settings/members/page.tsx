'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, postJson } from '../../../../lib/client.js';
import { tableBox, tableCls } from '../../../../lib/ui.js';

interface Data {
  members: Array<{ userId: string; nickname: string; phoneMasked: string; role: 'OWNER' | 'ADMIN' | 'VIEWER'; joinedAt: string }>;
  invitations: Array<{ id: string; phoneMasked: string; role: string; expiresAt: string }>;
  pendingTransfer: { id: string; fromUserId: string; toUserId: string } | null;
  me: string;
  myRole: 'OWNER' | 'ADMIN' | 'VIEWER';
}

const ROLE = { OWNER: '所有者', ADMIN: '管理员', VIEWER: '只读成员' } as const;

/** 成员管理（001 T030）：邀请、改角色、移除、转让所有权 */
export default function MembersPage() {
  const [d, setD] = useState<Data | null>(null);
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'ADMIN' | 'VIEWER'>('VIEWER');
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => setD(await api<Data>('/api/tenants/current/members')), []);
  useEffect(() => {
    load().catch((e: Error) => setMsg(e.message));
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '操作失败');
    }
  };

  if (!d) return <p className="text-sm text-gray-600">{msg || '加载中…'}</p>;
  const manager = d.myRole !== 'VIEWER';
  const transferToMe = d.pendingTransfer?.toUserId === d.me ? d.pendingTransfer : null;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">成员</h1>
      {msg && <p className="rounded bg-gray-100 px-3 py-2 text-sm">{msg}</p>}
      {transferToMe && (
        <div className="flex items-center gap-3 rounded border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
          所有者想把这个租户的所有权转给你。
          <button onClick={() => void run(() => postJson(`/api/tenants/current/ownership-transfer/${transferToMe.id}/accept`, {}), '你已成为所有者')} className="rounded bg-gray-900 px-3 py-1 text-white">
            接受
          </button>
        </div>
      )}

      {manager && (
        <section className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white p-4 text-sm">
          <span>邀请同事：</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="手机号" className="w-40 rounded border border-gray-300 px-2 py-1" />
          <select value={role} onChange={(e) => setRole(e.target.value as 'ADMIN' | 'VIEWER')} className="rounded border border-gray-300 px-2 py-1">
            <option value="VIEWER">只读成员（只能看看板）</option>
            <option value="ADMIN">管理员（管理店铺、成本、成员）</option>
          </select>
          <button
            onClick={() =>
              void run(async () => {
                await postJson('/api/tenants/current/invitations', { phone, role });
                setPhone('');
              }, '已邀请，对方用这个手机号登录后就会加入（7 天内有效）')
            }
            className="rounded bg-gray-900 px-3 py-1 text-white"
          >
            邀请
          </button>
        </section>
      )}

      <div className={tableBox}>
        <table className={tableCls}>
          <thead className="text-left text-gray-500">
            <tr>
              <th className="px-3 py-2">成员</th>
              <th className="px-3 py-2">手机号</th>
              <th className="px-3 py-2">角色</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {d.members.map((m) => (
              <tr key={m.userId} className="border-t border-gray-100">
                <td className="px-3 py-2">
                  {m.nickname}
                  {m.userId === d.me && <span className="ml-1 text-gray-400">（我）</span>}
                </td>
                <td className="px-3 py-2">{m.phoneMasked}</td>
                <td className="px-3 py-2">
                  {d.myRole === 'OWNER' && m.role !== 'OWNER' ? (
                    <select
                      value={m.role}
                      onChange={(e) => void run(() => postJson(`/api/tenants/current/members/${m.userId}`, { role: e.target.value }, 'PATCH'), '已修改角色')}
                      className="rounded border border-gray-300 px-2 py-1"
                    >
                      <option value="ADMIN">管理员</option>
                      <option value="VIEWER">只读成员</option>
                    </select>
                  ) : (
                    ROLE[m.role]
                  )}
                </td>
                <td className="space-x-3 px-3 py-2 text-right">
                  {d.myRole === 'OWNER' && m.role === 'ADMIN' && (
                    <button className="text-gray-700 hover:underline" onClick={() => void run(() => postJson('/api/tenants/current/ownership-transfer', { toUserId: m.userId }), '已发起转让，等对方确认')}>
                      转让所有权
                    </button>
                  )}
                  {manager && m.role !== 'OWNER' && m.userId !== d.me && !(d.myRole === 'ADMIN' && m.role === 'ADMIN') && (
                    <button className="text-red-600 hover:underline" onClick={() => void run(() => api(`/api/tenants/current/members/${m.userId}`, { method: 'DELETE' }), '已移除，对方立即失去访问权限')}>
                      移除
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {d.invitations.map((i) => (
              <tr key={i.id} className="border-t border-gray-100 text-gray-500">
                <td className="px-3 py-2">待加入</td>
                <td className="px-3 py-2">{i.phoneMasked}</td>
                <td className="px-3 py-2">{ROLE[i.role as keyof typeof ROLE]}（{i.expiresAt.slice(0, 10)} 前有效）</td>
                <td className="px-3 py-2 text-right">
                  {manager && (
                    <button className="hover:underline" onClick={() => void run(() => api(`/api/tenants/current/invitations/${i.id}`, { method: 'DELETE' }), '已撤销邀请')}>
                      撤销
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
