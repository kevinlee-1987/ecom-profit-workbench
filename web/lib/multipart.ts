import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import busboy from 'busboy';

/**
 * 流式解析 multipart/form-data（003 T022：不整份缓冲）。
 * 约定插件先发文本字段、最后发文件：收到文件时，把已收到的字段和文件流交给 onFile；文件之后的字段忽略。
 * 请求中没有文件时 onFile 不会被调用，返回 null。
 */
export async function withUploadedFile<T>(
  request: Request,
  onFile: (fields: Record<string, string>, file: { name: string; stream: Readable }) => Promise<T>,
): Promise<T | null> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!request.body || !contentType.startsWith('multipart/form-data')) return null;

  return new Promise<T | null>((resolve, reject) => {
    const fields: Record<string, string> = {};
    let handled = false;
    let bb: busboy.Busboy;
    try {
      bb = busboy({ headers: { 'content-type': contentType }, limits: { files: 1, fields: 20, fieldSize: 1024 } });
    } catch (e) {
      reject(e);
      return;
    }
    bb.on('field', (name, value) => {
      if (!handled) fields[name] = value;
    });
    bb.on('file', (name, stream, info) => {
      if (name !== 'file' || handled) {
        stream.resume();
        return;
      }
      handled = true;
      onFile(fields, { name: info.filename, stream }).then(resolve, reject);
    });
    bb.on('error', reject);
    bb.on('close', () => {
      if (!handled) resolve(null);
    });
    Readable.fromWeb(request.body as unknown as NodeWebReadableStream<Uint8Array>).pipe(bb);
  });
}
