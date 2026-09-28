import { describe, expect, it, vi } from 'vitest';
import { MOCK_ORIGIN, mockAllowlist } from '../../src/adapters/mock';
import { BackgroundTransport, NotAllowedError, PageTransport, TransportNetworkError, type PageApi } from '../../src/core/transport';

const MOCK_ALLOWLIST = mockAllowlist();

const ok = (body: string, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });

/** 002 T010：两种请求方式与允许调用清单 */
describe('BackgroundTransport', () => {
  it('允许清单中的地址：带 Cookie 发出，返回状态、类型和字节', async () => {
    const f = vi.fn(async (_url: string, _init: RequestInit) => ok('{"a":1}'));
    const r = await new BackgroundTransport(f).send({ method: 'GET', url: `${MOCK_ORIGIN}/api/session` }, MOCK_ALLOWLIST);
    expect(f).toHaveBeenCalledWith(`${MOCK_ORIGIN}/api/session`, expect.objectContaining({ method: 'GET', credentials: 'include' }));
    expect({ status: r.status, type: r.contentType, text: new TextDecoder().decode(r.bytes) }).toEqual({ status: 200, type: 'application/json', text: '{"a":1}' });
  });

  it('不在清单中的地址、方法不对、别的域名：不发请求直接拒绝', async () => {
    const f = vi.fn(async () => ok('{}'));
    const t = new BackgroundTransport(f);
    for (const req of [
      { method: 'POST' as const, url: `${MOCK_ORIGIN}/api/session` },
      { method: 'GET' as const, url: `${MOCK_ORIGIN}/api/goods/delete` },
      { method: 'GET' as const, url: `https://evil.example.com/api/session` },
      { method: 'GET' as const, url: `${MOCK_ORIGIN}/api/session?x=1` },
    ])
      await expect(t.send(req, MOCK_ALLOWLIST)).rejects.toBeInstanceOf(NotAllowedError);
    expect(f).not.toHaveBeenCalled();
  });

  it('重定向到清单外的地址时拒绝；网络错误转成 TransportNetworkError', async () => {
    const redirected = ok('x');
    Object.defineProperty(redirected, 'redirected', { value: true });
    Object.defineProperty(redirected, 'url', { value: 'https://cdn.example.com/file.csv' });
    await expect(new BackgroundTransport(async () => redirected).send({ method: 'GET', url: `${MOCK_ORIGIN}/download/abc` }, MOCK_ALLOWLIST)).rejects.toBeInstanceOf(NotAllowedError);
    await expect(
      new BackgroundTransport(async () => {
        throw new TypeError('Failed to fetch');
      }).send({ method: 'GET', url: `${MOCK_ORIGIN}/api/session` }, MOCK_ALLOWLIST),
    ).rejects.toBeInstanceOf(TransportNetworkError);
  });
});

describe('PageTransport', () => {
  const api = (over: Partial<PageApi> = {}) => {
    const calls: string[] = [];
    const a: PageApi = {
      createTab: async (url) => (calls.push(`open ${url}`), 7),
      waitComplete: async () => undefined,
      run: async (_id, args) => (calls.push(`run ${args[1]} ${args[0]}`), { status: 200, contentType: 'text/csv', base64: btoa('a,b') }),
      removeTab: async (id) => void calls.push(`close ${id}`),
      ...over,
    };
    return { a, calls };
  };

  it('打开后台页面 → 在页面中发同一个请求 → 关闭页面', async () => {
    const { a, calls } = api();
    const r = await new PageTransport(a).send({ method: 'POST', url: `${MOCK_ORIGIN}/api/export`, body: '{}', pageUrl: `${MOCK_ORIGIN}/page` }, MOCK_ALLOWLIST);
    expect(new TextDecoder().decode(r.bytes)).toBe('a,b');
    expect(calls).toEqual([`open ${MOCK_ORIGIN}/page`, `run POST ${MOCK_ORIGIN}/api/export`, 'close 7']);
  });

  it('要打开的页面也必须在清单中；超时 60 秒（这里用 20 毫秒）后报网络错误并关闭页面', async () => {
    const { a, calls } = api({ waitComplete: () => new Promise(() => undefined) });
    await expect(new PageTransport(a).send({ method: 'GET', url: `${MOCK_ORIGIN}/api/session`, pageUrl: 'https://evil.example.com/' }, MOCK_ALLOWLIST)).rejects.toBeInstanceOf(NotAllowedError);
    await expect(new PageTransport(a, 20).send({ method: 'GET', url: `${MOCK_ORIGIN}/api/session`, pageUrl: `${MOCK_ORIGIN}/page` }, MOCK_ALLOWLIST)).rejects.toBeInstanceOf(TransportNetworkError);
    expect(calls.at(-1)).toBe('close 7');
  });
});
