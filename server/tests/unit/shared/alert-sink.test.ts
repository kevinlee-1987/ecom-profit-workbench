import { afterEach, describe, expect, it } from 'vitest';
import { alert, clearAlertSinksForTest, flushAlertWindows, registerAlertSink, type OpsAlert } from '../../../src/shared/alert.js';
import { setLogSink } from '../../../src/shared/log.js';
import type { Redis } from '../../../src/shared/redis.js';

/** 内存版 Redis：只实现告警用到的命令，忽略过期时间 */
function fakeRedis(): Redis {
  const store = new Map<string, string>();
  return {
    async set(key: string, value: string, ...args: unknown[]) {
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async incr(key: string) {
      const n = Number(store.get(key) ?? '0') + 1;
      store.set(key, String(n));
      return n;
    },
    async del(...keys: string[]) {
      keys.forEach((k) => store.delete(k));
      return keys.length;
    },
    async scan(_cursor: string, _m: string, pattern: string) {
      const prefix = pattern.replace('*', '');
      return ['0', [...store.keys()].filter((k) => k.startsWith(prefix))];
    },
  } as unknown as Redis;
}

let restore: () => void = () => undefined;
afterEach(() => {
  clearAlertSinksForTest();
  restore();
});

describe('告警出口（005 T088）', () => {
  it('首次发生立即调用出口；窗口结束时次数有增加再调用一次；没有增加不再调用', async () => {
    restore = setLogSink(() => undefined);
    const got: OpsAlert[] = [];
    registerAlertSink({ name: 'test', send: async (a) => void got.push(a) });
    const redis = fakeRedis();
    const t0 = new Date('2026-09-27T00:00:00Z');
    const a = { code: 'MISSING_COLUMNS', tenantId: 't1', storeId: 's1', kind: 'ORDER', details: { missing: ['amount'], ruleVersion: 'x', rows: 3 } };
    await alert(redis, a, t0);
    await alert(redis, a, t0);
    await alert(redis, a, t0);
    expect(got).toEqual([{ code: 'MISSING_COLUMNS', reportKind: 'ORDER', fields: ['amount'], storeCount: 1, count: 1, firstAt: t0.toISOString(), lastAt: t0.toISOString() }]);
    // 载荷里没有租户、店铺标识和其他 details 值
    expect(JSON.stringify(got[0])).not.toMatch(/t1|s1|ruleVersion/);

    expect(await flushAlertWindows(redis, new Date(t0.getTime() + 10 * 60_000))).toBe(0); // 窗口还没结束
    expect(await flushAlertWindows(redis, new Date(t0.getTime() + 31 * 60_000))).toBe(1);
    expect(got[1]).toMatchObject({ count: 3, firstAt: t0.toISOString() });
    expect(await flushAlertWindows(redis, new Date(t0.getTime() + 40 * 60_000))).toBe(0);

    const b = { code: 'ROW_ERROR_RATE', storeId: 's2', kind: 'BILL' };
    await alert(redis, b, t0);
    expect(await flushAlertWindows(redis, new Date(t0.getTime() + 31 * 60_000))).toBe(0);
    expect(got).toHaveLength(3);
  });

  it('出口抛错只写日志，不影响业务调用', async () => {
    const lines: string[] = [];
    restore = setLogSink((l) => lines.push(l));
    registerAlertSink({ name: 'broken', send: async () => Promise.reject(new Error('webhook down')) });
    await expect(alert(fakeRedis(), { code: 'X', storeId: 's1' })).resolves.toEqual({ sent: true, count: 1 });
    expect(lines.some((l) => l.includes('alert.sink-failed') && l.includes('broken'))).toBe(true);
  });
});
