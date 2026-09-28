import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { HttpError } from '../shared/http-error.js';

/**
 * 大模型接口地址的校验与出站请求（008 research R4）：
 * - 保存时 parseProviderUrl：只许公网 https 域名（不许 IP 字面量、localhost、内部域名后缀、端口、用户名密码、#、查询串）
 * - 调用时 guardedFetch：连接前按实际解析出的每个 IP 检查，命中内网或保留地址就拒绝（在 lookup 里检查，避免 DNS 重绑定）
 * 环境变量配置的模型也走 guardedFetch，规则一致。
 */

export class UrlGuardError extends Error {
  readonly code = 'URL_BLOCKED';

  constructor(message: string) {
    super(message);
    this.name = 'UrlGuardError';
  }
}

const NOT_ALLOWED = () => new HttpError(400, 'URL_NOT_ALLOWED', '接口地址必须是公网 https 域名（不能是 IP、内网地址，不能带端口、用户名密码或查询参数）');
const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];
const MAX_URL_LENGTH = 300;

/** 保存前校验并规范化：返回去掉末尾斜杠的地址（主机名小写） */
export function parseProviderUrl(input: string): string {
  const raw = input.trim();
  if (!raw || raw.length > MAX_URL_LENGTH) throw NOT_ALLOWED();
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw NOT_ALLOWED();
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const explicitPort = /^https:\/\/[^/?#]*:\d*(?:[/?#]|$)/i.test(raw);
  if (u.protocol !== 'https:' || u.username || u.password || u.port !== '' || explicitPort || raw.includes('#') || u.search !== '') throw NOT_ALLOWED();
  if (isIP(host) !== 0 || !host.includes('.') || host === 'localhost' || INTERNAL_SUFFIXES.some((s) => host.endsWith(s))) throw NOT_ALLOWED();
  return `${u.protocol}//${host}${u.pathname.replace(/\/+$/, '')}`;
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** 内网、回环、链路本地、运营商 NAT、组播、文档与保留地址；不是合法 IP 的也视为拦截 */
export function isBlockedIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return blocked.check(ip, 'ipv4');
  if (version === 6) {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (mapped?.[1]) return blocked.check(mapped[1], 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return true;
}

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;
const defaultResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** net 的 lookup 回调形式：解析结果中只要有一个被拦截的地址就报 URL_BLOCKED */
export function guardedLookup(resolver: Resolver = defaultResolver) {
  return (hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback): void => {
    const all = typeof options === 'object' && options !== null && options.all === true;
    resolver(hostname)
      .then((list) => {
        const first = list[0];
        if (!first) throw Object.assign(new Error(`ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
        if (list.some((a) => isBlockedIp(a.address))) throw new UrlGuardError('接口地址解析到了内网或保留地址');
        if (all) callback(null, list);
        else callback(null, first.address, first.family);
      })
      .catch((e: NodeJS.ErrnoException) => callback(e, ''));
  };
}

export interface GuardedFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

/** 响应体上限：模型的正常回复远小于此，防止异常响应占满内存 */
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

/**
 * 只用于模型调用的出站请求：https、域名、连接时校验 IP；返回标准 Response。
 * 不跟随重定向（3xx 原样返回，调用方按失败处理），避免被引到未校验的地址。
 */
export function guardedFetch(url: string, init: GuardedFetchInit = {}, resolver?: Resolver): Promise<Response> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return Promise.reject(new UrlGuardError('接口地址格式不正确'));
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // IP 字面量不会经过 lookup，必须在这里拦截
  if (u.protocol !== 'https:' || u.username || u.password || (u.port !== '' && u.port !== '443') || isIP(host) !== 0) {
    return Promise.reject(new UrlGuardError('接口地址必须是公网 https 域名'));
  }
  const body = init.body === undefined ? undefined : Buffer.from(init.body, 'utf8');
  // 有请求体时写明长度，避免分块传输（部分模型网关不接受 chunked 请求）
  const headers = body ? { ...init.headers, 'content-length': String(body.length) } : (init.headers ?? {});
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      u,
      { method: init.method ?? 'GET', headers, lookup: guardedLookup(resolver), ...(init.signal ? { signal: init.signal } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_RESPONSE_BYTES) {
            req.destroy(new Error('响应过大'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const status = res.statusCode ?? 500;
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') out.set(k, v);
          resolve(new Response(NULL_BODY_STATUS.has(status) ? null : Buffer.concat(chunks), { status, headers: out }));
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
