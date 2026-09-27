import { timingSafeEqual } from 'node:crypto';
import { registerStub } from './stubs.js';

/**
 * 运营方鉴权（001 contracts/stub-replacements.md 中的 AdminAuth）。正式实现由 001 提供（运营方会话 + TOTP）。
 *
 * 001 实现前的替身：`Authorization: Bearer admin:<ADMIN_TOKEN>`，只在非生产环境、且设置了 ADMIN_TOKEN 时生效；
 * 生产环境启动时 assertNoStubsInProduction() 会因为这个替身直接报错（003 T062 替换）。
 */
export interface AdminAuth {
  /** 返回运营方标识；鉴权失败返回 null */
  resolveOperator(authorization: string | null): string | null;
}

export class DevAdminTokenAuth implements AdminAuth {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {
    registerStub('DevAdminTokenAuth');
  }

  resolveOperator(authorization: string | null): string | null {
    const token = this.env['ADMIN_TOKEN'];
    if (this.env['NODE_ENV'] === 'production' || !token || token.length < 16) return null;
    const m = /^Bearer admin:(.+)$/.exec(authorization ?? '');
    if (!m?.[1]) return null;
    const a = Buffer.from(m[1]);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b) ? 'dev-admin' : null;
  }
}
