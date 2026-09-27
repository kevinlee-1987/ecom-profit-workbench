import type { AuthConfig } from '../config.js';

/**
 * 人机验证（001 research R5，T019）：同一 IP 当天发送验证码超过 20 次后必须通过。
 * ticket 由前端验证码组件返回，格式为 `ticket|randstr`。
 */
export interface CaptchaVerifier {
  verify(ticket: string, ip: string): Promise<boolean>;
}

/** 开发用：一律放行（生产配置禁止使用） */
export class AllowCaptchaVerifier implements CaptchaVerifier {
  async verify(ticket: string): Promise<boolean> {
    return ticket.length > 0;
  }
}

/** 腾讯云验证码票据校验 */
export class TencentCaptchaVerifier implements CaptchaVerifier {
  constructor(private readonly cfg: AuthConfig['tencent']) {}

  async verify(ticket: string, ip: string): Promise<boolean> {
    const [t, randstr] = ticket.split('|');
    if (!t || !randstr) return false;
    const mod = await import('tencentcloud-sdk-nodejs-captcha');
    const Client = mod.captcha.v20190722.Client;
    const client = new Client({ credential: { secretId: this.cfg.secretId ?? '', secretKey: this.cfg.secretKey ?? '' }, region: '' });
    const res = await client.DescribeCaptchaResult({
      CaptchaType: 9,
      Ticket: t,
      Randstr: randstr,
      UserIp: ip,
      CaptchaAppId: Number(this.cfg.captchaAppId ?? 0),
      AppSecretKey: this.cfg.captchaAppSecretKey ?? '',
    });
    return res.CaptchaCode === 1;
  }
}

export function createCaptchaVerifier(cfg: AuthConfig): CaptchaVerifier {
  return cfg.captcha === 'tencent' ? new TencentCaptchaVerifier(cfg.tencent) : new AllowCaptchaVerifier();
}
