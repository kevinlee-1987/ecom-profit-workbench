import { registerStub } from './stubs.js';
import type { TenantScope } from './tenant/scope.js';

export type QuotaResult = { ok: true } | { ok: false; retryAfterSec: number; resetAt?: string };

/**
 * 配额校验（宪章原则 II：消耗资源的动作先校验配额；001 research R11）。
 * 正式实现由 001 提供（server/src/tenancy/quota.ts），001 实现前用 AllowAllQuotaChecker。
 */
export interface QuotaChecker {
  checkUpload(scope: TenantScope, storeId: string, kind: string): Promise<QuotaResult>;
  checkRebuild(scope: TenantScope, storeId: string): Promise<QuotaResult>;
}

/** 替身：全部放行。生产环境启动时会被 assertNoStubsInProduction 拦下 */
export class AllowAllQuotaChecker implements QuotaChecker {
  constructor() {
    registerStub('AllowAllQuotaChecker');
  }
  async checkUpload(): Promise<QuotaResult> {
    return { ok: true };
  }
  async checkRebuild(): Promise<QuotaResult> {
    return { ok: true };
  }
}

export { assertNoStubsInProduction } from './stubs.js';
