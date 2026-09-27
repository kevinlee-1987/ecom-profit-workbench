import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { TenantScope } from './tenant/scope.js';

/**
 * 对象存储的唯一入口（宪章原则 II，003 research R1）：腾讯云 COS 香港，只走 S3 兼容接口，可以切换到 R2 或本地 MinIO。
 * 原始报表路径：tenants/{tenantId}/stores/{storeId}/raw/{kind}/{yyyy-mm}/{batchId}.{ext}
 * 所有函数的第一个参数都是 TenantScope，并校验 key 属于这个租户，不属于就抛错。
 */
export class CrossTenantKeyError extends Error {
  constructor(key: string) {
    super(`对象存储路径不属于当前租户：${key.split('/').slice(0, 2).join('/')}/…`);
    this.name = 'CrossTenantKeyError';
  }
}

const SAFE = /^[A-Za-z0-9_-]+$/;

function assertSafe(name: string, v: string): void {
  if (!SAFE.test(v)) throw new Error(`${name} 含有非法字符`);
}

export function tenantPrefix(scope: TenantScope): string {
  assertSafe('tenantId', scope.tenantId);
  return `tenants/${scope.tenantId}/`;
}

export function storePrefix(scope: TenantScope, storeId: string): string {
  assertSafe('storeId', storeId);
  return `${tenantPrefix(scope)}stores/${storeId}/`;
}

/** @param date 用于分目录的时间，按 Asia/Shanghai 取年月 */
export function rawKey(scope: TenantScope, storeId: string, kind: string, batchId: string, ext: string, date: Date): string {
  assertSafe('kind', kind);
  assertSafe('batchId', batchId);
  assertSafe('ext', ext);
  const ym = new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 7);
  return `${storePrefix(scope, storeId)}raw/${kind}/${ym}/${batchId}.${ext}`;
}

export function assertKeyInTenant(scope: TenantScope, key: string): void {
  if (!key.startsWith(tenantPrefix(scope)) || key.includes('..')) throw new CrossTenantKeyError(key);
}

export interface StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** MinIO 需要 path-style；COS / R2 用默认值 */
  forcePathStyle?: boolean;
}

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`缺少环境变量 ${k}`);
    return v;
  };
  return {
    ...(env['S3_ENDPOINT'] ? { endpoint: env['S3_ENDPOINT'] } : {}),
    region: env['S3_REGION'] ?? 'ap-hongkong',
    bucket: need('S3_BUCKET'),
    accessKeyId: need('S3_ACCESS_KEY'),
    secretAccessKey: need('S3_SECRET_KEY'),
    forcePathStyle: env['S3_FORCE_PATH_STYLE'] === 'true',
  };
}

export class Storage {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(cfg: StorageConfig) {
    this.bucket = cfg.bucket;
    this.s3 = new S3Client({
      region: cfg.region,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
      forcePathStyle: cfg.forcePathStyle ?? false,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }

  async putRaw(scope: TenantScope, key: string, body: Readable | Buffer, contentLength: number): Promise<void> {
    assertKeyInTenant(scope, key);
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentLength: contentLength }));
  }

  async getRawStream(scope: TenantScope, key: string): Promise<Readable> {
    assertKeyInTenant(scope, key);
    const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return res.Body as Readable;
  }

  async deleteRaw(scope: TenantScope, key: string): Promise<void> {
    assertKeyInTenant(scope, key);
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(scope: TenantScope, key: string): Promise<boolean> {
    assertKeyInTenant(scope, key);
    const res = await this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: key, MaxKeys: 1 }));
    return (res.KeyCount ?? 0) > 0;
  }

  /** 列出前缀下的全部 key（只允许本租户的前缀） */
  async listKeys(scope: TenantScope, prefix: string): Promise<string[]> {
    assertKeyInTenant(scope, prefix);
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const res = await this.s3.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }),
      );
      for (const o of res.Contents ?? []) if (o.Key) keys.push(o.Key);
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  /** 删除一个店铺的全部原始文件（001 的 store.purge 时调用） */
  async deleteStorePrefix(scope: TenantScope, storeId: string): Promise<number> {
    const keys = await this.listKeys(scope, storePrefix(scope, storeId));
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      await this.s3.send(
        new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true } }),
      );
    }
    return keys.length;
  }
}
