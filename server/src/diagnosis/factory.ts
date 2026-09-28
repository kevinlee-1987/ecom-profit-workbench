import { Queue, Worker } from 'bullmq';
import { PlatformLlmSource } from '../admin-config/llm-source.js';
import type { ProfitDeps } from '../profit/deps.js';
import { createLlmProviders, loadDiagnosisPushConfig } from '../shared/config/diagnosis-push.js';
import type { Redis } from '../shared/redis.js';
import { DbQuotaChecker } from '../tenancy/quota.js';
import { DIAGNOSIS_QUEUE, type DiagnosisDeps, type ReportPushHook } from './deps.js';
import { runDiagnosis } from './jobs/diagnosis-run.js';

/** 组装 007 体检的依赖（web 与 worker 各一份）：查询层与 005/006 共用，配额用 001 的正式实现；模型来源为运营后台配置优先、环境变量兜底（008） */
export function createDiagnosisDeps(base: Pick<ProfitDeps, 'db' | 'stores' | 'visible'> & { redis: Redis }, env: NodeJS.ProcessEnv = process.env, onReportDone?: ReportPushHook): DiagnosisDeps {
  const cfg = loadDiagnosisPushConfig(env);
  return {
    ...base,
    queue: new Queue(DIAGNOSIS_QUEUE, { connection: base.redis }),
    quota: new DbQuotaChecker(base.db, base.redis),
    llm: new PlatformLlmSource({ db: base.db, redis: base.redis, secretKey: cfg.platformSecretKey, envProviders: createLlmProviders(cfg) }),
    ...(onReportDone ? { onReportDone } : {}),
  };
}

/** worker：并发 3；手动体检 priority 1，每周自动体检 10 */
export function startDiagnosisWorker(deps: DiagnosisDeps): Worker {
  return new Worker(DIAGNOSIS_QUEUE, (job) => runDiagnosis(deps, job.data), { connection: deps.redis, concurrency: 3 });
}
