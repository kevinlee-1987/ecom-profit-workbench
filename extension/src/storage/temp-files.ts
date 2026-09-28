/**
 * 待上传文件的暂存（002 T007、research R4）：IndexedDB `pdd-profit-temp`。
 * 只允许存**脱敏后**的文件（sync-runner 在脱敏完成之后才调用 putTemp）；上传成功、放弃或超过 24 小时后删除。
 */
const DB_NAME = 'pdd-profit-temp';
const STORE = 'files';
export const TEMP_TTL_MS = 24 * 3_600_000;

export interface TempFile {
  id: string;
  jobId: string;
  bytes: ArrayBuffer;
  format: 'csv' | 'xlsx';
  createdAt: number;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'));
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | null): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      let value: T | undefined;
      if (req) req.onsuccess = () => (value = req.result);
      t.oncomplete = () => resolve(value);
      t.onerror = () => reject(t.error ?? new Error('IndexedDB 事务失败'));
      t.onabort = () => reject(t.error ?? new Error('IndexedDB 事务中止'));
    });
  } finally {
    db.close();
  }
}

export async function putTemp(f: TempFile): Promise<void> {
  await run('readwrite', (s) => s.put(f));
}

export function getTemp(id: string): Promise<TempFile | undefined> {
  return run<TempFile>('readonly', (s) => s.get(id) as IDBRequest<TempFile>);
}

export async function deleteTemp(id: string): Promise<void> {
  await run('readwrite', (s) => s.delete(id));
}

/** 删除超过 24 小时的暂存文件；返回删除的数量 */
export async function purgeExpiredTemp(now: number = Date.now()): Promise<number> {
  const all = (await run<TempFile[]>('readonly', (s) => s.getAll() as IDBRequest<TempFile[]>)) ?? [];
  const expired = all.filter((f) => now - f.createdAt > TEMP_TTL_MS);
  for (const f of expired) await deleteTemp(f.id);
  return expired.length;
}
