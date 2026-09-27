import { describe, expect, it } from 'vitest';
import { AllowCaptchaVerifier } from '../../../src/auth/captcha/index.js';
import { sendOtp, verifyOtp } from '../../../src/auth/otp.js';
import { ConsoleSmsSender } from '../../../src/auth/sms/index.js';
import { clockRedis } from './fake-redis.js';

function setup() {
  const { redis, advance } = clockRedis();
  const sms = new ConsoleSmsSender(false);
  const deps = { redis, sms, captcha: new AllowCaptchaVerifier() };
  const send = (phoneHash = 'h1', ip = '1.1.1.1', captchaTicket?: string) => sendOtp(deps, { phone: '13900001111', phoneHash, ip, captchaTicket: captchaTicket ?? null });
  const lastCode = () => sms.sent.at(-1)?.code ?? '';
  return { redis, advance, send, lastCode, sms };
}

describe('短信验证码（001 T016，research R5）', () => {
  it('正确的验证码只能用一次；5 分钟后失效', async () => {
    const t = setup();
    await t.send();
    const code = t.lastCode();
    await expect(verifyOtp(t.redis, 'h1', code)).resolves.toBeUndefined();
    await expect(verifyOtp(t.redis, 'h1', code)).rejects.toMatchObject({ code: 'OTP_INVALID' });
    t.advance(60);
    await t.send();
    t.advance(301);
    await expect(verifyOtp(t.redis, 'h1', t.lastCode())).rejects.toMatchObject({ code: 'OTP_INVALID', extra: { remaining: 0 } });
  });

  it('输错会返回剩余次数；输错 5 次后作废，正确的码也不再能用', async () => {
    const t = setup();
    await t.send();
    const code = t.lastCode();
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 4; i >= 1; i--) await expect(verifyOtp(t.redis, 'h1', wrong)).rejects.toMatchObject({ extra: { remaining: i } });
    await expect(verifyOtp(t.redis, 'h1', wrong)).rejects.toMatchObject({ extra: { remaining: 0 } });
    await expect(verifyOtp(t.redis, 'h1', code)).rejects.toMatchObject({ code: 'OTP_INVALID' });
  });

  it('并发猜测也只能比较 5 次：20 个并发的错误请求之后，正确的码也已作废', async () => {
    const t = setup();
    await t.send();
    const code = t.lastCode();
    const wrong = code === '000000' ? '111111' : '000000';
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => verifyOtp(t.redis, 'h1', wrong)));
    const counted = results.filter((r) => r.status === 'rejected' && (r.reason as { extra?: { remaining?: number } }).extra?.remaining !== 0);
    expect(counted.length).toBeLessThanOrEqual(4);
    await expect(verifyOtp(t.redis, 'h1', code)).rejects.toMatchObject({ code: 'OTP_INVALID', extra: { remaining: 0 } });
  });

  it('同一手机号 60 秒冷却、每小时最多 5 次', async () => {
    const t = setup();
    await t.send();
    await expect(t.send()).rejects.toMatchObject({ status: 429, code: 'OTP_COOLDOWN' });
    for (let i = 0; i < 4; i++) {
      t.advance(61);
      await t.send();
    }
    t.advance(61);
    await expect(t.send()).rejects.toMatchObject({ status: 429, code: 'OTP_HOURLY_LIMIT' });
    t.advance(3600);
    await expect(t.send()).resolves.toBeUndefined();
  });

  it('同一 IP 每天 20 次，超过后需要人机验证（428 CAPTCHA_REQUIRED），通过后可以继续', async () => {
    const t = setup();
    for (let i = 0; i < 20; i++) await t.send(`p${i}`);
    await expect(t.send('p20')).rejects.toMatchObject({ status: 428, code: 'CAPTCHA_REQUIRED' });
    await expect(t.send('p20', '1.1.1.1', 'ticket|rand')).resolves.toBeUndefined();
    await expect(t.send('p21', '2.2.2.2')).resolves.toBeUndefined(); // 其他 IP 不受影响
  });
});
