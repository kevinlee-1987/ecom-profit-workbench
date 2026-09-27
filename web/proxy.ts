import { NextResponse, type NextRequest } from 'next/server.js';

/**
 * 路由粗筛（001 research R12，T014；Next 16 起叫 proxy）：不访问数据库，只按 Cookie 种类分流、拒绝混用、校验写请求来源。
 * 真正的会话解析和权限校验在各个 Route Handler 的 withUser / withOperator 中完成。
 */
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const PUBLIC_PAGES = ['/login', '/extension/connect'];
const PUBLIC_API = ['/api/auth/'];

const json = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

export function proxy(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;
  const sid = req.cookies.get('sid')?.value;
  const opSid = req.cookies.get('op_sid')?.value;
  const bearer = req.headers.get('authorization')?.startsWith('Bearer ') ?? false;
  const dev = process.env.NODE_ENV !== 'production' && process.env.DEV_AUTH === '1' && !!req.cookies.get('dev_session')?.value;
  const isAdmin = pathname.startsWith('/admin') || pathname.startsWith('/api/admin');
  const isApi = pathname.startsWith('/api/');

  // 用 Cookie 的写请求必须来自本站（插件用 Bearer 令牌，不带 Cookie，不受 CSRF 影响）
  if (isApi && !SAFE.has(req.method) && !bearer) {
    const origin = req.headers.get('origin') ?? (() => {
      try {
        return new URL(req.headers.get('referer') ?? '').origin;
      } catch {
        return null;
      }
    })();
    const allowed = [req.nextUrl.origin, process.env.PUBLIC_ORIGIN?.replace(/\/$/, '')].filter(Boolean);
    if (!origin || !allowed.includes(origin)) return json(403, 'CSRF', '请求来源不被允许');
  }

  if (isAdmin) {
    // 运营后台只认 op_sid；登录接口本身除外
    if (pathname.startsWith('/api/admin/auth/') || pathname === '/admin/login') return NextResponse.next();
    if (!opSid && !bearer) return isApi ? json(401, 'UNAUTHORIZED', '需要运营方身份') : NextResponse.redirect(new URL('/admin/login', req.url));
    return NextResponse.next();
  }

  if (isApi) {
    if (PUBLIC_API.some((p) => pathname.startsWith(p))) return NextResponse.next();
    // 业务接口不接受运营方会话（FR-027）
    if (opSid && !sid && !bearer) return json(401, 'OPERATOR_SESSION_NOT_ALLOWED', '运营方账号不能访问业务接口');
    return NextResponse.next();
  }

  if (PUBLIC_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return NextResponse.next();
  if (!sid && !dev) {
    const to = new URL('/login', req.url);
    to.searchParams.set('next', pathname);
    return NextResponse.redirect(to);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/|favicon.ico).*)'],
};
