import type { IngestDeps } from '@pdd-profit/server/ingest/deps.js';
import { createIngestDeps } from '@pdd-profit/server/ingest/factory.js';
import type { CostDeps } from '@pdd-profit/server/costs/deps.js';
import { createCostDeps } from '@pdd-profit/server/costs/factory.js';
import type { ProfitDeps } from '@pdd-profit/server/profit/deps.js';
import { createProfitDeps, profitMissingCostProvider } from '@pdd-profit/server/profit/factory.js';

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

/** 004 的依赖：数据库、Redis、incoming、店铺绑定与 003 共用 */
let costs: CostDeps | null = null;

export function costDeps(): CostDeps {
  costs ??= createCostDeps(ingestDeps(), process.env, { missing: profitMissingCostProvider(profitDeps()) });
  return costs;
}

/** 仅供测试：注入依赖 */
export function setCostDepsForTest(d: CostDeps | null): void {
  costs = d;
}

/** 005 的依赖：数据库、Redis、店铺绑定、配额与 003 共用 */
let profit: ProfitDeps | null = null;

export function profitDeps(): ProfitDeps {
  profit ??= createProfitDeps(ingestDeps());
  return profit;
}
