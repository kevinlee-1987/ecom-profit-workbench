import { z } from 'zod';

/**
 * 001 的配置（T002）：启动时用 zod 校验。开发和测试环境给出固定的开发用密钥；
 * 生产环境缺少必需项、或仍使用控制台短信 / 放行的人机验证时直接启动失败。
 */
const bool = z
  .enum(['true', 'false', '1', '0'])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.string().optional(),
  /** AES-256-GCM 密钥，base64 编码的 32 字节 */
  PHONE_ENC_KEY: z.string().optional(),
  /** HMAC-SHA256 密钥，至少 32 个字符 */
  PHONE_HMAC_KEY: z.string().optional(),
  SMS_SENDER: z.enum(['console', 'tencent']).default('console'),
  TENCENT_SECRET_ID: z.string().optional(),
  TENCENT_SECRET_KEY: z.string().optional(),
  TENCENT_SMS_SDK_APP_ID: z.string().optional(),
  TENCENT_SMS_SIGN_NAME: z.string().optional(),
  TENCENT_SMS_TEMPLATE_ID: z.string().optional(),
  TENCENT_SMS_REGION: z.string().default('ap-guangzhou'),
  CAPTCHA: z.enum(['allow', 'tencent']).default('allow'),
  TENCENT_CAPTCHA_APP_ID: z.string().optional(),
  TENCENT_CAPTCHA_APP_SECRET_KEY: z.string().optional(),
  WECHAT_APPID: z.string().optional(),
  WECHAT_SECRET: z.string().optional(),
  WECHAT_REDIRECT_URI: z.string().optional(),
  AUTH_WECHAT_ENABLED: bool,
  AUTH_ONE_TIME_LINK_ENABLED: bool,
  /** 允许连接的浏览器扩展 ID，逗号分隔 */
  EXTENSION_ID_ALLOWLIST: z.string().default(''),
  TERMS_VERSION: z.string().default('2026-09'),
  PRIVACY_VERSION: z.string().default('2026-09'),
  DEFAULT_PLAN: z.enum(['BETA', 'FREE', 'PAID_1', 'PAID_2', 'PAID_3']).default('BETA'),
  /** 对外访问的站点地址（一次性登录链接、写请求来源校验），如 https://app.example.com */
  PUBLIC_ORIGIN: z.string().default('http://localhost:3000'),
});

export interface AuthConfig {
  production: boolean;
  phoneEncKey: Buffer;
  phoneHmacKey: string;
  sms: 'console' | 'tencent';
  tencent: { secretId?: string; secretKey?: string; smsSdkAppId?: string; smsSignName?: string; smsTemplateId?: string; smsRegion: string; captchaAppId?: string; captchaAppSecretKey?: string };
  captcha: 'allow' | 'tencent';
  wechat: { enabled: boolean; appId?: string; secret?: string; redirectUri?: string };
  oneTimeLinkEnabled: boolean;
  extensionIds: string[];
  termsVersion: string;
  privacyVersion: string;
  defaultPlan: string;
  publicOrigin: string;
}

/** 开发与测试用的固定密钥（生产环境禁止使用） */
const DEV_ENC_KEY = Buffer.alloc(32, 7).toString('base64');
const DEV_HMAC_KEY = 'dev-only-phone-hmac-key-0123456789abcdef';

export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const e = schema.parse(env);
  const production = e.NODE_ENV === 'production';
  const problems: string[] = [];
  if (production) {
    if (!e.PHONE_ENC_KEY) problems.push('PHONE_ENC_KEY');
    if (!e.PHONE_HMAC_KEY) problems.push('PHONE_HMAC_KEY');
    if (e.SMS_SENDER === 'console') problems.push('SMS_SENDER 不能是 console');
    if (e.CAPTCHA === 'allow') problems.push('CAPTCHA 不能是 allow');
    if (e.SMS_SENDER === 'tencent') {
      for (const k of ['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY', 'TENCENT_SMS_SDK_APP_ID', 'TENCENT_SMS_SIGN_NAME', 'TENCENT_SMS_TEMPLATE_ID'] as const) if (!e[k]) problems.push(k);
    }
    if (e.AUTH_WECHAT_ENABLED && (!e.WECHAT_APPID || !e.WECHAT_SECRET || !e.WECHAT_REDIRECT_URI)) problems.push('WECHAT_APPID / WECHAT_SECRET / WECHAT_REDIRECT_URI');
  }
  if (problems.length > 0) throw new Error(`生产环境的登录配置不完整：${problems.join('、')}`);

  const phoneEncKey = Buffer.from(e.PHONE_ENC_KEY ?? DEV_ENC_KEY, 'base64');
  if (phoneEncKey.length !== 32) throw new Error('PHONE_ENC_KEY 必须是 base64 编码的 32 字节');
  const phoneHmacKey = e.PHONE_HMAC_KEY ?? DEV_HMAC_KEY;
  if (phoneHmacKey.length < 32) throw new Error('PHONE_HMAC_KEY 至少 32 个字符');

  return {
    production,
    phoneEncKey,
    phoneHmacKey,
    sms: e.SMS_SENDER,
    tencent: {
      ...(e.TENCENT_SECRET_ID ? { secretId: e.TENCENT_SECRET_ID } : {}),
      ...(e.TENCENT_SECRET_KEY ? { secretKey: e.TENCENT_SECRET_KEY } : {}),
      ...(e.TENCENT_SMS_SDK_APP_ID ? { smsSdkAppId: e.TENCENT_SMS_SDK_APP_ID } : {}),
      ...(e.TENCENT_SMS_SIGN_NAME ? { smsSignName: e.TENCENT_SMS_SIGN_NAME } : {}),
      ...(e.TENCENT_SMS_TEMPLATE_ID ? { smsTemplateId: e.TENCENT_SMS_TEMPLATE_ID } : {}),
      smsRegion: e.TENCENT_SMS_REGION,
      ...(e.TENCENT_CAPTCHA_APP_ID ? { captchaAppId: e.TENCENT_CAPTCHA_APP_ID } : {}),
      ...(e.TENCENT_CAPTCHA_APP_SECRET_KEY ? { captchaAppSecretKey: e.TENCENT_CAPTCHA_APP_SECRET_KEY } : {}),
    },
    captcha: e.CAPTCHA,
    wechat: {
      enabled: e.AUTH_WECHAT_ENABLED,
      ...(e.WECHAT_APPID ? { appId: e.WECHAT_APPID } : {}),
      ...(e.WECHAT_SECRET ? { secret: e.WECHAT_SECRET } : {}),
      ...(e.WECHAT_REDIRECT_URI ? { redirectUri: e.WECHAT_REDIRECT_URI } : {}),
    },
    oneTimeLinkEnabled: e.AUTH_ONE_TIME_LINK_ENABLED,
    extensionIds: e.EXTENSION_ID_ALLOWLIST.split(',').map((s) => s.trim()).filter(Boolean),
    termsVersion: e.TERMS_VERSION,
    privacyVersion: e.PRIVACY_VERSION,
    defaultPlan: e.DEFAULT_PLAN,
    publicOrigin: e.PUBLIC_ORIGIN.replace(/\/$/, ''),
  };
}
