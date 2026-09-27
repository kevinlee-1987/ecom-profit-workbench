'use client';

import { useState } from 'react';
import { ApiError, postJson } from '../../../../lib/client.js';

const TERMS = { termsVersion: '2026-09', privacyVersion: '2026-09' };

/** 第一次微信扫码后绑定手机号（001 US2-1）：手机号已注册就把微信绑到原账号，否则注册新账号 */
export default function BindPhonePage() {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [agree, setAgree] = useState(false);
  const [msg, setMsg] = useState('');
  const [cooldown, setCooldown] = useState(0);

  const send = async () => {
    setMsg('');
    try {
      await postJson('/api/auth/otp/send', { phone });
      setMsg('验证码已发送，5 分钟内有效');
      setCooldown(60);
      const t = setInterval(() => {
        setCooldown((c) => {
          if (c <= 1) clearInterval(t);
          return c - 1;
        });
      }, 1000);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '发送失败');
    }
  };

  const bind = async () => {
    setMsg('');
    try {
      await postJson('/api/auth/wechat/bind-phone', { phone, code, ...(agree ? { acceptTerms: TERMS } : {}) });
      window.location.href = '/dashboard';
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TERMS_REQUIRED') setMsg('新用户请先勾选同意服务协议和隐私政策');
      else if (e instanceof ApiError && e.status === 410) setMsg('绑定已超时，请回到登录页重新扫码');
      else setMsg(e instanceof Error ? e.message : '绑定失败');
    }
  };

  const input = 'w-full rounded border border-gray-300 px-3 py-2';
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-gray-200 bg-white p-6">
        <h1 className="text-xl font-semibold">绑定手机号</h1>
        <p className="text-sm text-gray-600">第一次用微信登录，需要绑定手机号。手机号已注册的，会把微信绑到原来的账号上。</p>
        <input className={input} inputMode="numeric" placeholder="手机号" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <div className="flex gap-2">
          <input className={input} inputMode="numeric" placeholder="6 位验证码" value={code} onChange={(e) => setCode(e.target.value)} />
          <button disabled={!phone || cooldown > 0} onClick={() => void send()} className="shrink-0 rounded bg-gray-100 px-3 text-sm disabled:opacity-50">
            {cooldown > 0 ? `${cooldown} 秒` : '获取验证码'}
          </button>
        </div>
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
        <button disabled={!phone || code.length !== 6} onClick={() => void bind()} className="w-full rounded bg-gray-900 py-2 text-white disabled:opacity-50">
          绑定并登录
        </button>
        {msg && <p className="text-sm text-gray-700">{msg}</p>}
      </div>
    </main>
  );
}
