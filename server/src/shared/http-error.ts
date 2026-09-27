/** 服务层抛出的、可以直接转成 HTTP 响应的错误：{error:{code,message}}（web/lib/http.ts 的 toResponse 处理） */
export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 428 | 429 | 502,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const notFoundError = (what = '记录') => new HttpError(404, 'NOT_FOUND', `${what}不存在`);
export const forbiddenError = () => new HttpError(403, 'FORBIDDEN', '没有管理成本的权限');
export const conflictError = () => new HttpError(409, 'CONFLICT', '数据已被他人修改，请刷新后重试');

/** PostgreSQL 唯一约束冲突（Prisma P2002 或驱动原始的 23505） */
export function isUniqueViolation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as { code?: unknown; cause?: unknown; meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } };
  if (o.code === 'P2002' || o.code === '23505') return true;
  if (o.meta?.driverAdapterError?.cause?.originalCode === '23505') return true;
  return o.cause !== undefined && o.cause !== e && isUniqueViolation(o.cause);
}
