import { getLocal, setLocal } from '../storage/local';
import type { RemoteConfig } from '../storage/types';
import type { Platform } from './adapter';

/**
 * 本产品服务端接口的类型化调用（002 T012、contracts/server-api.md）。
 * 所有请求带 `Authorization: Bearer <deviceToken>`；服务端只根据令牌确定租户（宪章原则 II）。
 * 收到 401 时清空令牌，面板提示重新登录。错误响应的格式为 `{error: {code, message, ...extra}}`。
 */
export const API_ORIGIN: string = import.meta.env.VITE_API_ORIGIN as string;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class NotLoggedInError extends ApiError {
  constructor() {
    super(401, 'UNAUTHORIZED', '请先登录');
    this.name = 'NotLoggedInError';
  }
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (i, init) => fetch(i, init);
/** 仅供测试替换 */
export function setApiFetch(f: FetchLike): void {
  fetchImpl = f;
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: BodyInit, json = true): Promise<T> {
  const auth = await getLocal('auth');
  if (!auth) throw new NotLoggedInError();
  const headers: Record<string, string> = { authorization: `Bearer ${auth.deviceToken}` };
  if (body !== undefined && json) headers['content-type'] = 'application/json';
  let res: Response;
  try {
    res = await fetchImpl(`${API_ORIGIN}${path}`, { method, headers, credentials: 'omit', ...(body !== undefined ? { body } : {}) });
  } catch {
    throw new ApiError(0, 'NETWORK', '无法连接到服务器');
  }
  if (res.status === 401) {
    await setLocal('auth', null);
    throw new NotLoggedInError();
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const err = (data as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    const { code, message, ...extra } = (err ?? {}) as Record<string, unknown>;
    throw new ApiError(res.status, typeof code === 'string' ? code : `HTTP_${res.status}`, typeof message === 'string' ? message : '服务器返回错误', extra);
  }
  return data as T;
}

const post = <T>(path: string, body: unknown) => call<T>('POST', path, JSON.stringify(body));

export interface ServerStore {
  storeId: string;
  platform: string;
  shopType?: string | null;
  platformStoreId: string;
  name: string;
  status: string;
  syncEnabled: boolean;
}

export interface UploadFields {
  /** 009：与绑定的平台不一致时服务端返回 409 PLATFORM_MISMATCH */
  platform: string;
  storeId: string;
  kind: string;
  subKind?: string;
  rangeFrom: string;
  rangeTo: string;
  downloadedAt: string;
  platformStoreId: string;
  pluginVersion: string;
}

export interface BatchView {
  batchId: string;
  status: string;
  rowCount: number | null;
  sellerMessage: string | null;
}

export interface CollectError {
  platform: string;
  storeId?: string;
  kind: string;
  step: string;
  code: string;
  pluginVersion: string;
  adapterVersion: string;
  pageMarker: string;
}

export interface SyncRound {
  storeId: string;
  roundId: string;
  purpose: string;
  pluginVersion: string;
  startedAt: string;
  finishedAt: string;
  items: Array<{ kind: string; subKind?: string; outcome: string; code?: string }>;
}

export const api = {
  listStores: () => call<{ items: ServerStore[] }>('GET', '/api/stores').then((r) => r.items),
  bindStore: (b: { platform: Platform; shopType?: string; platformStoreId: string; storeName: string }) => post<{ storeId: string; status: 'BOUND' }>('/api/stores/bind', b),
  transferStore: (b: { platform: Platform; shopType?: string; platformStoreId: string }) => post<{ storeId: string }>('/api/stores/transfer', { ...b, confirm: true }),
  config: () => call<RemoteConfig>('GET', '/api/extension/config'),
  upload(fields: UploadFields, file: { bytes: ArrayBuffer; name: string; type: string }): Promise<{ batchId: string; status: string }> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.set(k, v);
    // 文件放在字段之后：服务端流式读取时先拿到字段
    form.set('file', new Blob([file.bytes], { type: file.type }), file.name);
    return call('POST', '/api/ingest/uploads', form, false);
  },
  batch: (batchId: string) => call<BatchView>('GET', `/api/ingest/batches/${encodeURIComponent(batchId)}`),
  promoRealtime: (b: unknown) => post<void>('/api/ingest/promo-realtime', b),
  collectError: (b: CollectError) => post<void>('/api/extension/collect-errors', b),
  syncRound: (b: SyncRound) => post<void>('/api/extension/sync-rounds', b),
};
