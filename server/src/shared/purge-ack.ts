import { log } from './log.js';
import { registerStub } from './stubs.js';

/**
 * purge 完成确认（001 contracts/events.md）：各模块处理完 store.purge / tenant.purge 后调用。
 * 正式实现由 001 提供（写 PurgeAck，四个模块都确认后设置 Store.purgedAt）。
 */
export type PurgeModule = 'ingest' | 'costs' | 'profit' | 'diagnosis';

export interface PurgeAcker {
  purgeAck(tenantId: string, storeId: string | null, module: PurgeModule): Promise<void>;
}

/** 001 实现前的替身：只记日志 */
export class LogPurgeAcker implements PurgeAcker {
  constructor() {
    registerStub('LogPurgeAcker');
  }

  async purgeAck(tenantId: string, storeId: string | null, module: PurgeModule): Promise<void> {
    log('info', 'purge.ack', { tenantId, storeId, module });
  }
}
