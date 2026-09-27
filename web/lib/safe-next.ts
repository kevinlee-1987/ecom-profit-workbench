/**
 * 登录后跳转的目标（?next=）：按 URL 解析后必须仍在本站，否则回到看板。
 * 不能只判断字符串前缀：浏览器会把 `/\evil.com` 里的反斜杠当成斜杠、去掉制表符和换行，变成跳到外站。
 */
export function safeNext(next: string | null, origin: string, fallback = '/dashboard'): string {
  if (!next || !next.startsWith('/') || [...next].some((c) => c === '\\' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return fallback;
  try {
    const u = new URL(next, origin);
    return u.origin === origin ? `${u.pathname}${u.search}${u.hash}` : fallback;
  } catch {
    return fallback;
  }
}
