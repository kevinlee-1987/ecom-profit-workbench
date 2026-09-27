import type { AuthConfig } from '../config.js';

/** 短信发送（001 research R4，T018）。验证码只出现在短信里，不写日志 */
export interface SmsSender {
  sendOtp(phone: string, code: string): Promise<void>;
}

/** 开发和测试用：把验证码打印到控制台（生产配置禁止使用，见 config.ts） */
export class ConsoleSmsSender implements SmsSender {
  readonly sent: Array<{ phone: string; code: string }> = [];
  constructor(private readonly print = true) {}
  async sendOtp(phone: string, code: string): Promise<void> {
    this.sent.push({ phone, code });
    if (this.print) process.stdout.write(`[sms:dev] ${phone.slice(0, 3)}****${phone.slice(-4)} 验证码 ${code}\n`);
  }
}

/** 腾讯云短信（模板参数：验证码、有效分钟数） */
export class TencentSmsSender implements SmsSender {
  constructor(private readonly cfg: AuthConfig['tencent']) {}

  async sendOtp(phone: string, code: string): Promise<void> {
    const mod = await import('tencentcloud-sdk-nodejs-sms');
    const Client = mod.sms.v20210111.Client;
    const client = new Client({
      credential: { secretId: this.cfg.secretId ?? '', secretKey: this.cfg.secretKey ?? '' },
      region: this.cfg.smsRegion,
    });
    const res = await client.SendSms({
      PhoneNumberSet: [`+86${phone}`],
      SmsSdkAppId: this.cfg.smsSdkAppId ?? '',
      SignName: this.cfg.smsSignName ?? '',
      TemplateId: this.cfg.smsTemplateId ?? '',
      TemplateParamSet: [code, '5'],
    });
    const status = res.SendStatusSet?.[0];
    if (!status || status.Code !== 'Ok') throw new Error(`短信发送失败：${status?.Code ?? 'unknown'}`);
  }
}

export function createSmsSender(cfg: AuthConfig): SmsSender {
  return cfg.sms === 'tencent' ? new TencentSmsSender(cfg.tencent) : new ConsoleSmsSender();
}
