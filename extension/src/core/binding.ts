import { getLocal, setLocal, updateLocal } from '../storage/local';
import type { StoreBinding } from '../storage/types';
import type { DetectedStore } from './adapter';
import { api, ApiError, NotLoggedInError } from './api-client';

/**
 * 店铺绑定（002 T019、contracts/server-api.md「绑定与转移」，服务端由 001 实现）。
 * 插件只上报当前登录的平台店铺 ID 和名称；租户由服务端根据设备令牌确定。
 * 历史数据不随转移走：原租户的数据留在原租户（FR-004）。
 */
export type BindOutcome =
  | { kind: 'BOUND'; storeId: string }
  | { kind: 'NEEDS_TRANSFER' }
  | { kind: 'TRANSFER_COOLDOWN'; retryAfterSec: number | null }
  | { kind: 'PLAN_LIMIT'; message: string }
  | { kind: 'RATE_LIMITED' }
  | { kind: 'READ_ONLY' }
  | { kind: 'NOT_LOGGED_IN' }
  | { kind: 'ERROR'; message: string };

/** 绑定或转移成功后的回调（US5：开始回填，由 T036 接入） */
type OnBound = (b: StoreBinding) => Promise<void>;
let onBound: OnBound = async () => undefined;
export function setOnBound(f: OnBound): void {
  onBound = f;
}

/** 用服务端的店铺列表刷新本地缓存：只保留拼多多、状态 ACTIVE 的店铺 */
export async function refreshBindings(): Promise<StoreBinding[]> {
  const items = await api.listStores();
  const list: StoreBinding[] = items
    .filter((s) => s.platform === 'PDD' && s.status === 'ACTIVE')
    .map((s) => ({ storeId: s.storeId, platform: 'PDD', platformStoreId: s.platformStoreId, storeName: s.name, syncEnabled: s.syncEnabled }));
  await setLocal('bindings', list);
  return list;
}

export async function bindingFor(platformStoreId: string): Promise<StoreBinding | null> {
  return (await getLocal('bindings')).find((b) => b.platformStoreId === platformStoreId) ?? null;
}

async function markReadOnly(): Promise<void> {
  await updateLocal('scheduler', (s) => ({ ...s, readOnlyMember: true }));
}

function toOutcome(e: unknown): BindOutcome {
  if (e instanceof NotLoggedInError) return { kind: 'NOT_LOGGED_IN' };
  if (!(e instanceof ApiError)) return { kind: 'ERROR', message: '绑定失败，请稍后重试' };
  if (e.code === 'BOUND_TO_OTHER_TENANT') return { kind: 'NEEDS_TRANSFER' };
  if (e.code === 'TRANSFER_COOLDOWN') return { kind: 'TRANSFER_COOLDOWN', retryAfterSec: typeof e.extra['retryAfter'] === 'number' ? e.extra['retryAfter'] : null };
  if (e.code === 'PLAN_LIMIT') return { kind: 'PLAN_LIMIT', message: e.message };
  if (e.status === 429) return { kind: 'RATE_LIMITED' };
  if (e.code === 'FORBIDDEN_ROLE') return { kind: 'READ_ONLY' };
  return { kind: 'ERROR', message: e.message };
}

async function afterBound(storeId: string): Promise<BindOutcome> {
  const list = await refreshBindings();
  const b = list.find((x) => x.storeId === storeId);
  if (b) await onBound(b);
  return { kind: 'BOUND', storeId };
}

export async function bind(store: DetectedStore): Promise<BindOutcome> {
  try {
    const r = await api.bindStore({ platform: 'PDD', platformStoreId: store.platformStoreId, storeName: store.storeName });
    return await afterBound(r.storeId);
  } catch (e) {
    const o = toOutcome(e);
    if (o.kind === 'READ_ONLY') await markReadOnly();
    return o;
  }
}

/** 卖家确认后转移（已被其他账号绑定的店铺） */
export async function transfer(store: DetectedStore): Promise<BindOutcome> {
  try {
    const r = await api.transferStore({ platform: 'PDD', platformStoreId: store.platformStoreId });
    return await afterBound(r.storeId);
  } catch (e) {
    const o = toOutcome(e);
    if (o.kind === 'READ_ONLY') await markReadOnly();
    return o;
  }
}
