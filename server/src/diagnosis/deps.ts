import type { DashboardDeps } from '../dashboard/access.js';
import type { Tx } from '../shared/db.js';
import type { QuotaResult } from '../shared/quota.js';
import type { Redis } from '../shared/redis.js';
import type { TenantScope } from '../shared/tenant/scope.js';
import type { LlmSource } from './llm/provider.js';

/**
 * 007 体检的依赖（web 与 worker 各自组装）。查询层复用 006（DashboardDeps），配额用 001 的 DbQuotaChecker。
 */
export interface AiQuota {
  ok: boolean;
  limit: number | null;
  used: number;
  resetAt: string;
}

/** 001 QuotaChecker 中 007 用到的三个方法（research R6）：预检不扣、生成成功后在事务中扣减、每周自动体检额度 */
export interface DiagnosisQuota {
  peekAiDiagnosis(scope: TenantScope): Promise<AiQuota>;
  consumeAiDiagnosis(scope: TenantScope, tx: Tx): Promise<AiQuota>;
  checkAutoDiagnosis(scope: TenantScope): Promise<QuotaResult>;
}

export interface DiagnosisQueue {
  add(name: string, data: Record<string, unknown>, opts: { jobId: string; priority?: number }): Promise<unknown>;
}

/** 体检完成后推送报告（US2 接入）；没有推送模块时为空 */
export type ReportPushHook = (scope: TenantScope, runId: string) => Promise<void>;

export interface DiagnosisDeps extends DashboardDeps {
  redis: Redis;
  queue: DiagnosisQueue;
  quota: DiagnosisQuota;
  /** 模型来源：每次体检开始时加载一次，按顺序为默认 → 备用（008 research R2） */
  llm: LlmSource;
  onReportDone?: ReportPushHook;
  /** 测试注入 */
  clock?: () => Date;
  /** 从发起体检算起的总预算，默认 55 秒（contracts/llm.md 第 5 节） */
  budgetMs?: number;
  /** 单次模型调用超时，默认 25 秒 */
  llmTimeoutMs?: number;
}

export const DIAGNOSIS_QUEUE = 'diagnosis';
export const now = (deps: Pick<DiagnosisDeps, 'clock'>) => (deps.clock ? deps.clock() : new Date());
