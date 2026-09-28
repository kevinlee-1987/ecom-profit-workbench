'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, postJson } from '../../../lib/client.js';

/**
 * 模型配置（008 US1，contracts/admin-api.md 第 1 节）：列表只显示脱敏密钥；每次保存都要填原因；
 * 保存后没有启用的模型时服务端返回 NEEDS_CONFIRM，这里确认后带 confirmNoProvider 重发；并发冲突时提示刷新。
 */
interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKeyMasked: string;
  position: number;
  enabled: boolean;
}
interface ListResponse {
  source: 'DB' | 'ENV';
  version: number;
  items: Provider[];
  env: Array<{ name: string; baseUrl: string; model: string; hasKey: boolean }>;
}
interface Draft {
  id?: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  enabled: boolean;
  /** 编辑时的原接口地址：地址改了必须重新填写密钥（服务端同样拒绝，防止把原密钥发到新地址） */
  origUrl?: string;
}

type Run = (fn: () => Promise<unknown>, ok: string) => Promise<void>;

const input = 'w-full rounded border border-gray-300 px-2 py-1 text-sm';
const btn = 'rounded bg-gray-900 px-3 py-1 text-sm text-white disabled:opacity-50';
const ghost = 'rounded border border-gray-300 px-3 py-1 text-sm hover:bg-gray-50 disabled:opacity-50';
const link = 'text-sm text-blue-700 hover:underline disabled:text-gray-300';
const empty: Draft = { name: '', baseUrl: '', model: '', apiKey: '', enabled: true };

/** 写操作：遇到 NEEDS_CONFIRM 时询问后带 confirmNoProvider 重发 */
async function send(path: string, body: Record<string, unknown>, method: string): Promise<unknown> {
  try {
    return await postJson(path, body, method);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'NEEDS_CONFIRM' && window.confirm(`${e.message}。确定继续吗？`)) return postJson(path, { ...body, confirmNoProvider: true }, method);
    throw e;
  }
}

export function LlmProvidersTab({ run }: { run: Run }) {
  const [data, setData] = useState<ListResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');

  const load = useCallback(async () => setData(await api<ListResponse>('/api/admin/llm-providers')), []);
  useEffect(() => {
    void load();
  }, [load]);

  const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');
  // 新增，或编辑时改了接口地址：必须填写密钥
  const needKey = !draft?.id || trimUrl(draft.baseUrl) !== trimUrl(draft.origUrl ?? '');

  /** 所有写操作共用：询问原因 → 发送 → 刷新（冲突时也刷新） */
  const write = (question: string, ok: string, fn: (reason: string, version: number) => Promise<unknown>) => {
    if (!data) return;
    const reason = window.prompt(question);
    if (!reason) return;
    void run(async () => {
      try {
        await fn(reason, data.version);
        setDraft(null);
      } finally {
        await load();
      }
    }, ok);
  };

  const save = () => {
    if (!draft) return;
    const body: Record<string, unknown> = { name: draft.name, baseUrl: draft.baseUrl, model: draft.model, enabled: draft.enabled };
    if (draft.apiKey) body.apiKey = draft.apiKey;
    write(draft.id ? `修改「${draft.name}」，原因：` : `新增「${draft.name}」，原因：`, '已保存，下一次体检开始使用', (reason, expectedVersion) =>
      draft.id ? send(`/api/admin/llm-providers/${draft.id}`, { ...body, reason, expectedVersion }, 'PUT') : send('/api/admin/llm-providers', { ...body, reason, expectedVersion }, 'POST'),
    );
  };

  const test = async (payload: Record<string, unknown>) => {
    setTesting(true);
    setTestResult('');
    try {
      const r = await postJson<{ ok: boolean; ms: number; error?: string }>('/api/admin/llm-providers/test', payload);
      setTestResult(r.ok ? `连接成功，耗时 ${(r.ms / 1000).toFixed(1)} 秒` : `连接失败：${r.error ?? '未知原因'}`);
    } catch (e) {
      setTestResult(e instanceof Error ? e.message : '测试失败');
    } finally {
      setTesting(false);
    }
  };

  const move = (i: number, dir: -1 | 1) => {
    if (!data) return;
    const ids = data.items.map((p) => p.id);
    const j = i + dir;
    const a = ids[i];
    const b = ids[j];
    if (a === undefined || b === undefined) return;
    ids[i] = b;
    ids[j] = a;
    write('调整顺序，原因：', '顺序已保存', (reason, expectedVersion) => postJson('/api/admin/llm-providers/order', { ids, reason, expectedVersion }, 'PUT'));
  };

  if (!data) return <p className="text-sm text-gray-500">加载中…</p>;
  const enabled = data.items.filter((p) => p.enabled);
  const defaultId = enabled[0]?.id;

  return (
    <section className="space-y-4">
      {data.source === 'ENV' ? (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <p className="font-medium">当前使用部署配置（环境变量）</p>
          <p className="mt-1">
            {data.env.length === 0 ? '部署配置中没有模型，体检使用模板报告。' : `按顺序：${data.env.map((e) => `${e.name}（${e.model}${e.hasKey ? '' : '，缺密钥'}）`).join(' → ')}`}
          </p>
          <p className="mt-1 text-xs">在这里保存任何模型后，改为使用后台配置，部署配置中的模型不再使用。</p>
        </div>
      ) : (
        enabled.length === 0 && <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">没有启用的模型，体检全部使用模板报告（不扣次数）。</p>
      )}

      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-600">排在最前的启用模型是默认模型，其余启用的按顺序作为备用；保存后下一次体检开始生效。</p>
        <button
          className={btn}
          onClick={() => {
            setDraft({ ...empty });
            setTestResult('');
          }}
        >
          新增模型
        </button>
      </div>

      {data.items.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead className="text-gray-500">
            <tr>
              <th className="py-1">顺序</th>
              <th>名称</th>
              <th>接口地址</th>
              <th>模型名</th>
              <th>密钥</th>
              <th>状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.items.map((p, i) => (
              <tr key={p.id} className="border-t border-gray-100">
                <td className="py-1.5">
                  <button className={link} disabled={i === 0} onClick={() => move(i, -1)} aria-label="上移">
                    ↑
                  </button>
                  <button className={`${link} ml-1`} disabled={i === data.items.length - 1} onClick={() => move(i, 1)} aria-label="下移">
                    ↓
                  </button>
                </td>
                <td>
                  {p.name}
                  {p.id === defaultId && <span className="ml-1 rounded bg-gray-900 px-1.5 text-xs text-white">默认</span>}
                </td>
                <td className="max-w-64 truncate font-mono text-xs text-gray-600" title={p.baseUrl}>
                  {p.baseUrl}
                </td>
                <td>{p.model}</td>
                <td className="font-mono text-xs">{p.apiKeyMasked}</td>
                <td>{p.enabled ? <span className="text-green-700">启用</span> : <span className="text-gray-400">停用</span>}</td>
                <td className="space-x-3 whitespace-nowrap text-right">
                  <button className={link} onClick={() => void test({ id: p.id })} disabled={testing}>
                    测试
                  </button>
                  <button
                    className={link}
                    onClick={() => {
                      setDraft({ id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model, apiKey: '', enabled: p.enabled, origUrl: p.baseUrl });
                      setTestResult('');
                    }}
                  >
                    编辑
                  </button>
                  <button
                    className={link}
                    onClick={() => write(`${p.enabled ? '停用' : '启用'}「${p.name}」，原因：`, p.enabled ? '已停用' : '已启用', (reason, expectedVersion) => send(`/api/admin/llm-providers/${p.id}`, { enabled: !p.enabled, reason, expectedVersion }, 'PUT'))}
                  >
                    {p.enabled ? '停用' : '启用'}
                  </button>
                  <button className="text-sm text-red-700 hover:underline" onClick={() => write(`删除「${p.name}」，原因：`, '已删除', (reason, expectedVersion) => send(`/api/admin/llm-providers/${p.id}`, { reason, expectedVersion }, 'DELETE'))}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {testResult && !draft && <p className="text-sm text-gray-700">{testResult}</p>}

      {draft && (
        <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
          <h3 className="font-medium">{draft.id ? `编辑「${draft.name}」` : '新增模型'}</h3>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm">
              名称
              <input className={input} maxLength={30} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label className="text-sm">
              模型名
              <input className={input} maxLength={100} placeholder="如 deepseek-chat、qwen-plus" value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
            </label>
            <label className="text-sm md:col-span-2">
              接口地址（兼容 OpenAI 的对话接口，公网 https 域名）
              <input className={input} maxLength={300} placeholder="https://api.deepseek.com/v1" value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} />
            </label>
            <label className="text-sm md:col-span-2">
              密钥{draft.id && needKey ? '（接口地址已修改，请重新填写）' : ''}
              <input className={input} type="password" autoComplete="off" placeholder={needKey ? '' : '留空表示不修改'} value={draft.apiKey} onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
              启用
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              className={ghost}
              disabled={testing || !draft.baseUrl || !draft.model || (!draft.apiKey && needKey)}
              onClick={() => void test({ draft: { baseUrl: draft.baseUrl, model: draft.model, ...(draft.apiKey ? { apiKey: draft.apiKey } : {}), ...(draft.id ? { id: draft.id } : {}) } })}
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button className={btn} disabled={!draft.name || !draft.baseUrl || !draft.model || (!draft.apiKey && needKey)} onClick={save}>
              保存
            </button>
            <button className={ghost} onClick={() => setDraft(null)}>
              取消
            </button>
            {testResult && <span className="text-sm text-gray-700">{testResult}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
