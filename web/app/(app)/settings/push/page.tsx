'use client';

import { useEffect, useState } from 'react';
import { ApiError, api, postJson } from '../../../../lib/client.js';

interface Config {
  configured: boolean;
  webhookMasked: string | null;
  enabled: { report: boolean; daily: boolean; weeklyAuto: boolean; notice: boolean };
  lastTest: { at: string; ok: boolean } | null;
  lastSend: { at: string; ok: boolean; error: string | null } | null;
  version: number;
}
interface Me {
  role: string | null;
}

const SWITCHES: Array<[keyof Config['enabled'], string, string]> = [
  ['report', '体检报告', '手动体检完成后推送报告摘要'],
  ['daily', '每日摘要', '每天 9:00 推送昨日经营摘要'],
  ['weeklyAuto', '每周自动体检', '每周一 9:00 自动体检一次并推送（不占手动体检次数）'],
  ['notice', '系统提醒', '店铺被转出、额度快用完、暂停同步、报表超过 24 小时未同步'],
];
const time = (iso: string) => new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

/** 企业微信推送设置（007 T036）：保存后只显示脱敏地址；没有 push.configure 权限时只读 */
export default function PushSettingsPage() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState('');

  const load = async () => setCfg(await api<Config>('/api/push/config'));
  useEffect(() => {
    void load();
    void api<Me>('/api/me').then((m) => setCanEdit(m.role === 'OWNER' || m.role === 'ADMIN'));
  }, []);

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

  if (!cfg) return <p className="text-sm text-gray-500">加载中…</p>;
  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-xl font-semibold">企业微信推送</h1>
      {msg && <p className="rounded bg-gray-50 px-3 py-2 text-sm">{msg}</p>}
      <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4 text-sm">
        <h2 className="font-medium">群机器人 Webhook</h2>
        <p>{cfg.configured ? `已配置：${cfg.webhookMasked}` : '未配置'}</p>
        {canEdit && (
          <>
            <p className="text-gray-500">在企业微信群里「添加群机器人」，复制 Webhook 地址粘贴到这里。地址会加密保存，之后只显示部分字符。</p>
            <div className="flex gap-2">
              <input className="flex-1 rounded border border-gray-300 px-2 py-1" placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" value={url} onChange={(e) => setUrl(e.target.value)} />
              <button
                className="rounded bg-gray-900 px-3 py-1 text-white disabled:opacity-50"
                disabled={!url}
                onClick={() =>
                  void run(async () => {
                    await postJson('/api/push/config', { webhookUrl: url, expectedVersion: cfg.version }, 'PUT');
                    setUrl('');
                  }, '已保存')
                }
              >
                保存
              </button>
            </div>
            {cfg.configured && (
              <div className="flex gap-3">
                <button className="text-blue-700 underline" onClick={() => void run(async () => {
                  const r = await postJson<{ ok: boolean; error?: string }>('/api/push/test', {});
                  if (!r.ok) throw new ApiError(400, 'TEST_FAILED', r.error ?? '发送失败');
                }, '测试消息已发送，请到群里查看')}>
                  发送测试消息
                </button>
                <button
                  className="text-red-700 underline"
                  onClick={() => {
                    if (window.confirm('删除后不再推送，未发送的消息也会取消。确定删除？')) void run(() => api('/api/push/config', { method: 'DELETE' }), '已删除');
                  }}
                >
                  删除
                </button>
              </div>
            )}
          </>
        )}
        {cfg.lastTest && <p className="text-gray-500">最近测试：{time(cfg.lastTest.at)} {cfg.lastTest.ok ? '成功' : '失败'}</p>}
        {cfg.lastSend && (
          <p className={cfg.lastSend.ok ? 'text-gray-500' : 'text-red-600'}>
            最近推送：{time(cfg.lastSend.at)} {cfg.lastSend.ok ? '成功' : `失败（${cfg.lastSend.error ?? '未知原因'}）`}
          </p>
        )}
      </section>
      <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4 text-sm">
        <h2 className="font-medium">推送内容</h2>
        {SWITCHES.map(([k, label, hint]) => (
          <label key={k} className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              disabled={!canEdit || !cfg.configured}
              checked={cfg.enabled[k]}
              onChange={(e) => void run(() => postJson('/api/push/config', { enabled: { [k]: e.target.checked }, expectedVersion: cfg.version }, 'PUT'), '已保存')}
            />
            <span>
              {label}
              <span className="ml-2 text-gray-500">{hint}</span>
            </span>
          </label>
        ))}
      </section>
    </div>
  );
}
