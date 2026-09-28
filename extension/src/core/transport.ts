import type { TransportMode } from './adapter';

/**
 * 访问平台后台的两种请求方式（002 T010、research R3）。适配器只能通过这里发请求（eslint 禁止适配器直接 fetch），
 * 两种方式都先核对目标地址是否在适配器的允许调用清单中，不在就直接拒绝（contracts/platform-adapter.md 约束 1）。
 *
 * 明确不做：不逆向、不伪造平台的校验参数，不改请求头冒充页面。PAGE 方式在真实页面里发出同一个请求，由页面自己附加参数。
 */
export interface AllowRule {
  method: 'GET' | 'POST';
  /** 完整地址（含协议和域名）必须整体匹配 */
  url: RegExp;
  /** 只允许读取和发起导出两类，任何会改变店铺状态的接口都不能登记（FR-008） */
  purpose: 'READ' | 'EXPORT';
}

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** PAGE 方式要打开的平台页面（在这个页面里发请求） */
  pageUrl?: string;
}

export interface HttpResponse {
  status: number;
  contentType: string;
  bytes: ArrayBuffer;
}

export interface Transport {
  readonly mode: TransportMode;
  send(req: HttpRequest, allow: readonly AllowRule[]): Promise<HttpResponse>;
}

export class NotAllowedError extends Error {
  constructor(method: string, url: string) {
    super(`不在允许调用清单中：${method} ${new URL(url).pathname}`);
    this.name = 'NotAllowedError';
  }
}

/** 网络层失败（断网、超时、页面打不开）；由适配器转成 AdapterError('NETWORK') */
export class TransportNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransportNetworkError';
  }
}

export function isAllowed(req: Pick<HttpRequest, 'method' | 'url'>, allow: readonly AllowRule[]): boolean {
  return allow.some((r) => r.method === req.method && r.url.test(req.url) && (r.purpose === 'READ' || r.purpose === 'EXPORT'));
}

export function assertAllowed(req: Pick<HttpRequest, 'method' | 'url'>, allow: readonly AllowRule[]): void {
  if (!isAllowed(req, allow)) throw new NotAllowedError(req.method, req.url);
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Service Worker 中直接请求；有 host 权限时浏览器会带上卖家已登录的 Cookie */
export class BackgroundTransport implements Transport {
  readonly mode = 'BACKGROUND' as const;
  constructor(private readonly fetchImpl: FetchLike = (i, init) => fetch(i, init)) {}

  async send(req: HttpRequest, allow: readonly AllowRule[]): Promise<HttpResponse> {
    assertAllowed(req, allow);
    let res: Response;
    try {
      res = await this.fetchImpl(req.url, {
        method: req.method,
        credentials: 'include',
        ...(req.headers ? { headers: req.headers } : {}),
        ...(req.body !== undefined ? { body: req.body } : {}),
      });
    } catch (e) {
      throw new TransportNetworkError(e instanceof Error ? e.name : 'fetch failed');
    }
    // 跟随了重定向时，最终地址也必须在允许清单中（例如下载地址跳到平台的文件域名）
    if (res.redirected && !isAllowed({ method: 'GET', url: res.url }, allow)) throw new NotAllowedError('GET', res.url);
    return { status: res.status, contentType: res.headers.get('content-type') ?? '', bytes: await res.arrayBuffer() };
  }
}

/** PAGE 方式用到的浏览器能力（便于测试时替换） */
export interface PageApi {
  createTab(url: string): Promise<number>;
  waitComplete(tabId: number, timeoutMs: number): Promise<void>;
  /** 在页面主环境中执行 pageFetch，返回它的结果 */
  run(tabId: number, args: [string, string, Record<string, string>, string | null]): Promise<PageFetchResult | undefined>;
  removeTab(tabId: number): Promise<void>;
}

export interface PageFetchResult {
  status: number;
  contentType: string;
  base64: string;
}

/** 在平台页面主环境中执行（chrome.scripting.executeScript world: MAIN），不能引用外部变量 */
export async function pageFetch(url: string, method: string, headers: Record<string, string>, body: string | null): Promise<PageFetchResult> {
  const res = await fetch(url, { method, headers, credentials: 'include', ...(body !== null ? { body } : {}) });
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  return { status: res.status, contentType: res.headers.get('content-type') ?? '', base64: btoa(bin) };
}

export const PAGE_TIMEOUT_MS = 60_000;

function base64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** 打开一个不抢焦点的后台页面，在页面中发出同一个请求，完成后关闭；超时 60 秒 */
export class PageTransport implements Transport {
  readonly mode = 'PAGE' as const;
  constructor(
    private readonly api: PageApi,
    private readonly timeoutMs: number = PAGE_TIMEOUT_MS,
  ) {}

  async send(req: HttpRequest, allow: readonly AllowRule[]): Promise<HttpResponse> {
    assertAllowed(req, allow);
    if (!req.pageUrl) throw new TransportNetworkError('PAGE 方式缺少要打开的页面');
    assertAllowed({ method: 'GET', url: req.pageUrl }, allow);
    const tabId = await this.api.createTab(req.pageUrl);
    try {
      const work = (async () => {
        await this.api.waitComplete(tabId, this.timeoutMs);
        return this.api.run(tabId, [req.url, req.method, req.headers ?? {}, req.body ?? null]);
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TransportNetworkError('页面请求超时')), this.timeoutMs);
      });
      const r = await Promise.race([work, timeout]).finally(() => clearTimeout(timer));
      if (!r) throw new TransportNetworkError('页面请求没有返回结果');
      return { status: r.status, contentType: r.contentType, bytes: base64ToBuffer(r.base64) };
    } catch (e) {
      if (e instanceof TransportNetworkError) throw e;
      throw new TransportNetworkError(e instanceof Error ? e.name : 'page request failed');
    } finally {
      await this.api.removeTab(tabId).catch(() => undefined);
    }
  }
}
