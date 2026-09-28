import { updateLocal } from '../storage/local';
import { adapters, AdapterError, type Platform } from './adapter';
import { api } from './api-client';
import { report } from './errors-report';
import { log } from './log';
import { precheck } from './sync-runner';

/**
 * 今日实时推广花费（002 T029、FR-011）：每 15 分钟读取一次各推广计划当天的累计花费和成交额，发给服务端，
 * 只供看板显示「今日实时」，不参与利润计算。失败只记录并上报，不影响报表同步。
 * 每个平台各读一次（009）；不支持实时花费的平台（适配器返回 null）跳过。
 */
export type RealtimeResult = 'SENT' | 'SKIPPED' | 'FAILED';

export async function syncRealtimePromo(now: Date = new Date()): Promise<RealtimeResult> {
  const results: RealtimeResult[] = [];
  for (const a of adapters()) results.push(await syncPlatform(a.platform, now));
  return results.includes('FAILED') ? 'FAILED' : results.includes('SENT') ? 'SENT' : 'SKIPPED';
}

async function syncPlatform(platform: Platform, now: Date): Promise<RealtimeResult> {
  const pre = await precheck(platform, now);
  if (!pre.ok) return 'SKIPPED';
  const { adapter, binding } = pre;
  try {
    const r = await adapter.fetchRealtimePromo();
    if (!r) return 'SKIPPED';
    // 再核对一次：读取期间换了店铺就丢弃
    const store = await adapter.detectStore();
    if (store?.platformStoreId !== binding.platformStoreId) return 'SKIPPED';
    await api.promoRealtime({ storeId: binding.storeId, platformStoreId: binding.platformStoreId, capturedAt: now.toISOString(), date: r.date, plans: r.plans });
    await updateLocal('scheduler', (s) => ({ ...s, lastRealtimeAt: now.toISOString() }));
    return 'SENT';
  } catch (e) {
    if (e instanceof AdapterError) await report({ platform, storeId: binding.storeId, kind: 'PROMO_REALTIME', step: e.step, code: e.code, pageMarker: e.pageMarker }, adapter.adapterVersion);
    log('warn', { event: 'realtime.failed', platform, storeId: binding.storeId, code: e instanceof AdapterError ? e.code : e instanceof Error ? e.name : 'unknown' });
    return 'FAILED';
  }
}
