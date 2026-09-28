import { getLocal, setLocal, updateLocal } from '../storage/local';
import type { StoreBinding } from '../storage/types';
import { isPlatform, type DetectedStore, type Platform } from './adapter';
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
  /** 009：这家店已有有效绑定，但店铺类型变了（例如淘宝店升级为天猫店），需要先在网页上解绑 */
  | { kind: 'SHOP_TYPE_CHANGED'; message: string }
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

/** 用服务端的店铺列表刷新本地缓存：保留插件已支持的平台、状态 ACTIVE 的店铺 */
export async function refreshBindings(): Promise<StoreBinding[]> {
  const items = await api.listStores();
  const list: StoreBinding[] = [];
  for (const s of items) {
    if (s.status !== 'ACTIVE' || !isPlatform(s.platform)) continue;
    list.push({ storeId: s.storeId, platform: s.platform, ...(s.shopType ? { shopType: s.shopType } : {}), platformStoreId: s.platformStoreId, storeName: s.name, syncEnabled: s.syncEnabled });
  }
  await setLocal('bindings', list);
  return list;
}

/** 按「平台 + 平台店铺 ID」查找：不同平台的店铺 ID 可能相同，不能只按店铺 ID 找 */
export async function bindingFor(platform: Platform, platformStoreId: string): Promise<StoreBinding | null> {
  return (await getLocal('bindings')).find((b) => b.platform === platform && b.platformStoreId === platformStoreId) ?? null;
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
  if (e.code === 'SHOP_TYPE_CHANGED') return { kind: 'SHOP_TYPE_CHANGED', message: e.message };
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

/** 平台来自识别到这家店的适配器；店铺类型来自适配器的识别结果 */
const shopTypeOf = (store: DetectedStore) => (store.shopType ? { shopType: store.shopType } : {});

export async function bind(platform: Platform, store: DetectedStore): Promise<BindOutcome> {
  try {
    const r = await api.bindStore({ platform, ...shopTypeOf(store), platformStoreId: store.platformStoreId, storeName: store.storeName });
    return await afterBound(r.storeId);
  } catch (e) {
    const o = toOutcome(e);
    if (o.kind === 'READ_ONLY') await markReadOnly();
    return o;
  }
}

/** 卖家确认后转移（已被其他账号绑定的店铺） */
export async function transfer(platform: Platform, store: DetectedStore): Promise<BindOutcome> {
  try {
    const r = await api.transferStore({ platform, ...shopTypeOf(store), platformStoreId: store.platformStoreId });
    return await afterBound(r.storeId);
  } catch (e) {
    const o = toOutcome(e);
    if (o.kind === 'READ_ONLY') await markReadOnly();
    return o;
  }
}
