'use client';

import { useState } from 'react';
import { ApiError, postJson } from '../../../../lib/client.js';

const TERMS = { termsVersion: '2026-09', privacyVersion: '2026-09' };

/** 一次性登录链接（001 T053）：运营方线下沟通后发出；本人勾选同意协议后才登录，链接只能用一次 */
export default function LoginLinkPage() {
  const [agree, setAgree] = useState(false);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const go = async () => {
    setMsg('');
    setBusy(true);
    try {
      const t = new URLSearchParams(window.location.search).get('t') ?? '';
      await postJson('/api/auth/link/consume', { t, ...(agree ? { acceptTerms: TERMS } : {}) });
      window.location.href = '/dashboard';
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TERMS_REQUIRED') setMsg('请先勾选同意服务协议和隐私政策');
      else if (e instanceof ApiError && e.status === 410) setMsg('链接已失效或已被使用，请联系我们重新发送，或直接用手机验证码登录');
      else setMsg(e instanceof Error ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-gray-200 bg-white p-6">
        <h1 className="text-xl font-semibold">使用登录链接</h1>
        <p className="text-sm text-gray-600">这是为你单独生成的登录链接，只能使用一次。</p>
        <label className="flex items-start gap-2 text-sm text-gray-600">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1" />
          <span>
            我已阅读并同意
            <a href="/legal/terms" className="text-blue-700 underline">
              服务协议
            </a>
            和
            <a href="/legal/privacy" className="text-blue-700 underline">
              隐私政策
            </a>
          </span>
        </label>
        <button disabled={busy} onClick={() => void go()} className="w-full rounded bg-blue-600 py-2 text-white disabled:opacity-50">
          登录
        </button>
        {msg && <p className="text-sm text-red-600">{msg}</p>}
        <a href="/login" className="block text-center text-sm text-gray-500 underline">
          改用手机验证码登录
        </a>
      </div>
    </main>
  );
}
