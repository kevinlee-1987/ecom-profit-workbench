'use client';

import { useEffect, useState } from 'react';
import { ApiError, postJson } from '../../../lib/client.js';
import { safeNext } from '../../../lib/safe-next.js';

const TERMS = { termsVersion: '2026-09', privacyVersion: '2026-09' };

const WX_ERRORS: Record<string, string> = {
  CANCELLED: '已取消微信授权',
  STATE_MISMATCH: '扫码已过期，请重新扫码',
  USER_DISABLED: '账号已停用',
  WECHAT_EXCHANGE_FAILED: '微信授权失败，请重新扫码',
};

/** 手机验证码登录（001 T022）：新用户需要勾选同意服务协议和隐私政策；微信扫码入口受 AUTH_WECHAT_ENABLED 控制（T026） */
export function LoginForm({ wechat }: { wechat: boolean }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [agree, setAgree] = useState(false);
  const [msg, setMsg] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [captcha, setCaptcha] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const e = new URLSearchParams(window.location.search).get('wx_error');
    if (e) setMsg(WX_ERRORS[e] ?? '微信登录失败，请改用手机验证码登录');
  }, []);

  const tick = (sec: number) => {
    setCooldown(sec);
    const t = setInterval(() => {
      setCooldown((c) => {
        if (c <= 1) clearInterval(t);
        return c - 1;
      });
    }, 1000);
  };

  const send = async (captchaTicket?: string) => {
    setMsg('');
    try {
      await postJson('/api/auth/otp/send', { phone, ...(captchaTicket ? { captchaTicket } : {}) });
      setMsg('验证码已发送，5 分钟内有效');
      setCaptcha(false);
      tick(60);
    } catch (e) {
      if (e instanceof ApiError && e.status === 428) {
        setCaptcha(true);
        setMsg('发送次数较多，请先完成人机验证');
      } else setMsg(e instanceof Error ? e.message : '发送失败');
    }
  };

  const login = async () => {
    setMsg('');
    setBusy(true);
    try {
      await postJson('/api/auth/otp/verify', { phone, code, ...(agree ? { acceptTerms: TERMS } : {}) });
      const next = new URLSearchParams(window.location.search).get('next');
      window.location.href = safeNext(next, window.location.origin);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TERMS_REQUIRED') setMsg('首次登录请先勾选同意服务协议和隐私政策');
      else setMsg(e instanceof Error ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const input = 'w-full rounded border border-gray-300 px-3 py-2';
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-gray-200 bg-white p-6">
        <div>
          <h1 className="text-xl font-semibold">登录利润工作台</h1>
          <p className="mt-1 text-sm text-gray-500">看清每个店、每个商品、每个推广计划是否真的赚钱</p>
        </div>
        <input className={input} inputMode="numeric" placeholder="手机号" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <div className="flex gap-2">
          <input className={input} inputMode="numeric" placeholder="6 位验证码" value={code} onChange={(e) => setCode(e.target.value)} />
          <button disabled={!phone || cooldown > 0} onClick={() => void send()} className="shrink-0 rounded bg-gray-100 px-3 text-sm disabled:opacity-50">
            {cooldown > 0 ? `${cooldown} 秒` : '获取验证码'}
          </button>
        </div>
        {captcha && (
          <button onClick={() => void send(window.prompt('人机验证票据（开发环境随便填）') ?? undefined)} className="text-sm text-blue-700 underline">
            完成人机验证并重新发送
          </button>
        )}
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
            （首次登录即注册）
          </span>
        </label>
        <button disabled={busy || !phone || code.length !== 6} onClick={() => void login()} className="w-full rounded bg-gray-900 py-2 text-white disabled:opacity-50">
          登录
        </button>
        {msg && <p className="text-sm text-gray-700">{msg}</p>}
        {wechat && (
          <a href="/api/auth/wechat/start" className="block w-full rounded border border-green-600 py-2 text-center text-green-700">
            微信扫码登录
          </a>
        )}
      </div>
    </main>
  );
}
