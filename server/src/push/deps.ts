import type { Db } from '../shared/db.js';
import type { Redis } from '../shared/redis.js';
import type { SecretBox } from '../shared/secret-box.js';

/** 007 推送模块的依赖（web 与 worker 各自组装） */
export interface PushQueue {
  add(name: string, data: Record<string, unknown>, opts: { jobId: string; delay?: number }): Promise<unknown>;
}

export interface PushDeps {
  db: Db;
  redis: Redis;
  box: SecretBox;
  queue: PushQueue;
  /** 推送消息里的链接前缀 */
  appBaseUrl: string;
  /** 测试注入 mock 企业微信 */
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}

export const PUSH_SEND_QUEUE = 'push-send';
export const PUSH_CRON_QUEUE = 'push-cron';
export const PUSH_EVENTS_QUEUE = 'push-events';
export const pushNow = (deps: Pick<PushDeps, 'clock'>) => (deps.clock ? deps.clock() : new Date());
