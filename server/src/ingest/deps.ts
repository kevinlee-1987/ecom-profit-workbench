import type { Db } from '../shared/db.js';
import type { EventBus } from '../shared/events.js';
import type { Incoming } from '../shared/incoming.js';
import type { QuotaChecker } from '../shared/quota.js';
import type { Redis } from '../shared/redis.js';
import type { Storage } from '../shared/storage.js';
import type { StoreBindingLookup } from '../shared/tenancy/store-lookup.js';
import type { ReportRegistry } from './registry.js';

/** 入库队列上的任务（003 contracts/events-and-jobs.md） */
export interface IngestQueue {
  add(name: string, data: Record<string, unknown>, opts: { jobId: string } & Record<string, unknown>): Promise<unknown>;
}

/** 003 上传与处理管道需要的依赖；web 和 worker 各自组装一份（同机共享 incoming 目录，research R2） */
export interface IngestDeps {
  db: Db;
  redis: Redis;
  storage: Storage;
  incoming: Incoming;
  events: Pick<EventBus, 'publish'>;
  queue: IngestQueue;
  stores: StoreBindingLookup;
  quota: QuotaChecker;
  registry: ReportRegistry;
  maxUploadBytes: number;
}
