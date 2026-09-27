import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { TenantScope } from './tenant/scope.js';

/**
 * 上传文件在处理期间的本机临时区（003 research R2）：{INCOMING_DIR}/{tenantId}/{storeId}/{batchId}。
 * 文件在这里接受个人信息检查，通过后才上传到对象存储；无论结果如何，处理结束时都会删除，
 * 另有每小时的清理任务删除超过 24 小时的残留。web 和 worker 必须部署在同一台主机上共享这个目录。
 */
export class FileTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`文件超过 ${Math.round(maxBytes / 1024 / 1024)} MB`);
    this.name = 'FileTooLargeError';
  }
}

const SAFE = /^[A-Za-z0-9_-]+$/;

export class Incoming {
  constructor(readonly root: string) {}

  path(scope: TenantScope, storeId: string, batchId: string): string {
    for (const [k, v] of [['tenantId', scope.tenantId], ['storeId', storeId], ['batchId', batchId]] as const) {
      if (!SAFE.test(v)) throw new Error(`${k} 含有非法字符`);
    }
    return join(this.root, scope.tenantId, storeId, batchId);
  }

  /** 流式写入并计算 sha256；超过 maxBytes 时中止并删除已写入的部分 */
  async write(
    scope: TenantScope,
    storeId: string,
    batchId: string,
    body: Readable,
    maxBytes: number,
  ): Promise<{ path: string; size: number; sha256: string }> {
    const path = this.path(scope, storeId, batchId);
    await mkdir(join(this.root, scope.tenantId, storeId), { recursive: true });
    const hash = createHash('sha256');
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new FileTooLargeError(maxBytes));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(body, meter, createWriteStream(path));
    } catch (e) {
      await rm(path, { force: true });
      throw e;
    }
    return { path, size, sha256: hash.digest('hex') };
  }

  read(scope: TenantScope, storeId: string, batchId: string): Readable {
    return createReadStream(this.path(scope, storeId, batchId));
  }

  async exists(scope: TenantScope, storeId: string, batchId: string): Promise<boolean> {
    try {
      await stat(this.path(scope, storeId, batchId));
      return true;
    } catch {
      return false;
    }
  }

  async remove(scope: TenantScope, storeId: string, batchId: string): Promise<void> {
    await rm(this.path(scope, storeId, batchId), { force: true });
  }

  /** 列出修改时间早于 hours 小时前的文件（清理任务用；不区分租户） */
  async listOlderThan(hours: number, now: Date = new Date()): Promise<string[]> {
    const cutoff = now.getTime() - hours * 3600_000;
    const out: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = join(dir, e.name);
        if (e.isDirectory() && depth < 2) await walk(p, depth + 1);
        else if (e.isFile() && (await stat(p)).mtimeMs < cutoff) out.push(p);
      }
    };
    await walk(this.root, 0);
    return out;
  }
}
