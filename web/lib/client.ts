/**
 * 浏览器端的小工具：调用本站接口、读取当前店铺。
 * 身份靠 cookie（001 之前是开发替身 `dev_session`），接口返回 `{error:{code,message}}` 时抛出 ApiError。
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init });
  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败（${res.status}）`);
  }
  return body as T;
}

export const postJson = <T>(path: string, body: unknown, method = 'POST') =>
  api<T>(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function cookie(name: string): string {
  const m = new RegExp(`(?:^|; )${name}=([^;]*)`).exec(document.cookie);
  return m?.[1] ? decodeURIComponent(m[1]) : '';
}

export function readDevIdentity(): { tenantId: string; userId: string; storeId: string } {
  const [tenantId = '', userId = ''] = cookie('dev_session').split(':');
  return { tenantId, userId, storeId: cookie('dev_store') };
}

export function writeDevIdentity(v: { tenantId: string; userId: string; storeId: string }): void {
  const opts = '; path=/; max-age=2592000; samesite=lax';
  document.cookie = `dev_session=${encodeURIComponent(`${v.tenantId}:${v.userId}`)}${opts}`;
  document.cookie = `dev_store=${encodeURIComponent(v.storeId)}${opts}`;
}

/** 当前店铺（001 之前取开发替身 cookie） */
export function currentStoreId(): string {
  return cookie('dev_store');
}
