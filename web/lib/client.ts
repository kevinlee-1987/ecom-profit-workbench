/**
 * 浏览器端的小工具：调用本站接口、读取当前店铺。
 * 身份靠会话 Cookie（httpOnly 的 sid），接口返回 `{error:{code,message}}` 时抛出 ApiError。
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

/** 当前选中的店铺（只影响页面显示哪家店的数据；接口仍按会话中的租户校验店铺归属） */
export function readCurrentStore(): string {
  return cookie('current_store');
}

const STORE_EVENT = 'current-store-change';

export function writeCurrentStore(storeId: string): void {
  document.cookie = `current_store=${encodeURIComponent(storeId)}; path=/; max-age=31536000; samesite=lax`;
  window.dispatchEvent(new Event(STORE_EVENT));
}

/**
 * 订阅当前店铺：立即回调一次，之后每次切换（包括首次访问时顶部栏选定默认店铺）再回调；返回取消订阅函数，直接用作 useEffect 的返回值。
 */
export function onCurrentStore(cb: (storeId: string) => void): () => void {
  const fire = () => cb(readCurrentStore());
  fire();
  window.addEventListener(STORE_EVENT, fire);
  return () => window.removeEventListener(STORE_EVENT, fire);
}
