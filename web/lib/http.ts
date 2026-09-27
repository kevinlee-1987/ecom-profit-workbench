import { NotFoundError } from '@pdd-profit/server/ingest/services/status.service.js';
import { UploadError } from '@pdd-profit/server/ingest/services/upload.service.js';
import { log } from '@pdd-profit/server/shared/log.js';

/** 统一的错误响应格式：{ error: { code, message } }（003 contracts/http-api.md） */
export function errorResponse(status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: { code, message, ...extra } }, { status });
}

export const unauthorized = () => errorResponse(401, 'UNAUTHORIZED', '请先登录');
export const notFound = () => errorResponse(404, 'NOT_FOUND', '不存在');

/** 把服务层的已知错误转成 HTTP 响应；未知错误记日志并返回 500，不向客户端暴露细节 */
export function toResponse(e: unknown): Response {
  if (e instanceof UploadError) return errorResponse(e.status, e.code, e.message, e.extra);
  if (e instanceof NotFoundError) return notFound();
  log('error', 'http.unhandled', { error: e instanceof Error ? e.name : 'unknown' });
  return errorResponse(500, 'INTERNAL', '处理失败，请稍后重试');
}
