import { Queue, Worker } from 'bullmq';
import { loadDiagnosisPushConfig } from '../shared/config/diagnosis-push.js';
import type { Db } from '../shared/db.js';
import type { Redis } from '../shared/redis.js';
import { SecretBox } from '../shared/secret-box.js';
import { PUSH_SEND_QUEUE, type PushDeps } from './deps.js';
import { sendPushMessage } from './jobs/push-send.js';

/** 组装 007 推送的依赖（web 与 worker 各一份） */
export function createPushDeps(base: { db: Db; redis: Redis }, env: NodeJS.ProcessEnv = process.env): PushDeps {
  const cfg = loadDiagnosisPushConfig(env);
  return { ...base, box: new SecretBox(cfg.pushSecretKey), queue: new Queue(PUSH_SEND_QUEUE, { connection: base.redis }), appBaseUrl: cfg.appBaseUrl };
}

/** worker：发送队列（延后、重试由任务自己重新入队，见 push-send.ts） */
export function startPushSendWorker(deps: PushDeps): Worker {
  return new Worker(PUSH_SEND_QUEUE, (job) => sendPushMessage(deps, job.data), { connection: deps.redis, concurrency: 5 });
}
