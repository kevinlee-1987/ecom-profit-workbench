'use client';

import { useState } from 'react';
import { postJson } from '../../../../lib/client.js';

/** 运营后台登录：用户名 + 密码，再输入验证器 App 的 6 位动态码（001 T055） */
export default function AdminLoginPage() {
  const [step, setStep] = useState<'password' | 'totp'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');

  const submit = async () => {
    setMsg('');
    try {
      if (step === 'password') {
        await postJson('/api/admin/auth/login', { username, password });
        setStep('totp');
      } else {
        await postJson('/api/admin/auth/totp', { code });
        window.location.href = '/admin';
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '登录失败');
    }
  };

  const input = 'w-full rounded border border-gray-300 px-3 py-2';
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-gray-200 bg-white p-6">
        <h1 className="text-xl font-semibold">运营后台</h1>
        {step === 'password' ? (
          <>
            <input className={input} placeholder="用户名" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <input className={input} type="password" placeholder="密码" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </>
        ) : (
          <input className={input} inputMode="numeric" placeholder="验证器 6 位动态码" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
        )}
        <button onClick={() => void submit()} className="w-full rounded bg-gray-900 py-2 text-white">
          {step === 'password' ? '下一步' : '登录'}
        </button>
        {msg && <p className="text-sm text-red-600">{msg}</p>}
      </div>
    </main>
  );
}
