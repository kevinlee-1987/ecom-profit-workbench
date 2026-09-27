import type { IngestDeps } from '@pdd-profit/server/ingest/deps.js';
import { createIngestDeps } from '@pdd-profit/server/ingest/factory.js';

/** 003 依赖的进程内单例（web 与 worker 同机部署、共享 incoming 目录，research R2） */
let deps: IngestDeps | null = null;

export function ingestDeps(): IngestDeps {
  deps ??= createIngestDeps();
  return deps;
}

/** 仅供测试：注入依赖 */
export function setIngestDepsForTest(d: IngestDeps | null): void {
  deps = d;
}
