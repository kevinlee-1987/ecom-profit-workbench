import { InvalidPhoneError } from '@pdd-profit/server/auth/phone-crypto.js';
import { NotFoundError } from '@pdd-profit/server/ingest/services/status.service.js';
import { UploadError } from '@pdd-profit/server/ingest/services/upload.service.js';
import { HttpError } from '@pdd-profit/server/shared/http-error.js';
import { log } from '@pdd-profit/server/shared/log.js';

/** 统一的错误响应格式：{ error: { code, message } }（003 contracts/http-api.md） */
export function errorResponse(status: number, code: string, message: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ error: { code, message, ...extra } }, { status });
}

export const unauthorized = () => errorResponse(401, 'UNAUTHORIZED', '请先登录');
export const notFound = () => errorResponse(404, 'NOT_FOUND', '不存在');

/** 把服务层的已知错误转成 HTTP 响应；未知错误记日志并返回 500，不向客户端暴露细节 */
export function toResponse(e: unknown): Response {
  if (e instanceof UploadError || e instanceof HttpError) return errorResponse(e.status, e.code, e.message, e.extra);
  if (e instanceof NotFoundError) return notFound();
  if (e instanceof InvalidPhoneError) return errorResponse(400, 'VALIDATION', e.message);
  log('error', 'http.unhandled', { error: e instanceof Error ? e.name : 'unknown' });
  return errorResponse(500, 'INTERNAL', '处理失败，请稍后重试');
}

type JsonRead = { ok: true; body: unknown } | { ok: false; response: Response };

/** 读取 JSON 请求体，超过 maxBytes 时返回 413（先看 Content-Length，再按实际读取的字节数判断） */
export async function readJsonLimited(request: Request, maxBytes: number): Promise<JsonRead> {
  const tooLarge = (): JsonRead => ({ ok: false, response: errorResponse(413, 'PAYLOAD_TOO_LARGE', `请求体不能超过 ${Math.round(maxBytes / 1024)} KB`) });
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > maxBytes) return tooLarge();
  if (!request.body) return { ok: false, response: errorResponse(400, 'VALIDATION', '缺少请求体') };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return tooLarge();
    }
    chunks.push(value);
  }
  try {
    return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, response: errorResponse(400, 'VALIDATION', '请求体不是合法的 JSON') };
  }
}
