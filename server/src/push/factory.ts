import { Queue, Worker } from 'bullmq';
import { loadDiagnosisPushConfig } from '../shared/config/diagnosis-push.js';
import type { Db } from '../shared/db.js';
import type { Redis } from '../shared/redis.js';
import { SecretBox } from '../shared/secret-box.js';
import { registerStub } from '../shared/stubs.js';
import { PUSH_SEND_QUEUE, type PushDeps } from './deps.js';
import { sendPushMessage } from './jobs/push-send.js';
import { WEBHOOK_PREFIX } from './webhook.js';

/** 组装 007 推送的依赖（web 与 worker 各一份） */
export function createPushDeps(base: { db: Db; redis: Redis }, env: NodeJS.ProcessEnv = process.env): PushDeps {
  const fetchImpl = wecomMockFetch(env);
  const cfg = loadDiagnosisPushConfig(env);
  return { ...base, box: new SecretBox(cfg.pushSecretKey), queue: new Queue(PUSH_SEND_QUEUE, { connection: base.redis }), appBaseUrl: cfg.appBaseUrl, ...(fetchImpl ? { fetchImpl } : {}) };
}

/**
 * 端到端测试用：设置 WECOM_MOCK_URL 时，把发往企业微信的请求改发到 mock 服务（地址校验不变，只换实际请求的主机）。
 * 登记为替身；生产环境设置了这个变量直接报错。
 */
function wecomMockFetch(env: NodeJS.ProcessEnv): typeof fetch | undefined {
  const mock = env.WECOM_MOCK_URL;
  if (!mock) return undefined;
  if (env.NODE_ENV === 'production') throw new Error('生产环境不允许设置 WECOM_MOCK_URL');
  registerStub('push.wecom-mock');
  const origin = new URL(WEBHOOK_PREFIX).origin;
  return (input, init) => fetch(String(input).replace(origin, mock.replace(/\/$/, '')), init);
}

/** worker：发送队列（延后、重试由任务自己重新入队，见 push-send.ts） */
export function startPushSendWorker(deps: PushDeps): Worker {
  return new Worker(PUSH_SEND_QUEUE, (job) => sendPushMessage(deps, job.data), { connection: deps.redis, concurrency: 5 });
}
