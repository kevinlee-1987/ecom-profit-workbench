import { afterEach, describe, expect, it } from 'vitest';
import { alert } from '../../../src/shared/alert.js';
import { setLogSink } from '../../../src/shared/log.js';
import type { Redis } from '../../../src/shared/redis.js';

/** 只实现 alert 用到的 SET NX EX 与 INCR */
function fakeRedis(): Redis {
  const store = new Map<string, number>();
  return {
    async set(key: string, value: string, _ex: 'EX', _sec: number, nx: 'NX') {
      if (nx === 'NX' && store.has(key)) return null;
      store.set(key, Number(value));
      return 'OK';
    },
    async incr(key: string) {
      const n = (store.get(key) ?? 0) + 1;
      store.set(key, n);
      return n;
    },
  } as unknown as Redis;
}

let restore: (() => void) | null = null;
afterEach(() => restore?.());

describe('告警合并（003 T039，research R12）', () => {
  it('30 分钟内同一个键只发一次，count 累加', async () => {
    const lines: string[] = [];
    restore = setLogSink((l) => lines.push(l));
    const redis = fakeRedis();
    const a = { code: 'MISSING_COLUMNS', storeId: 's1', kind: 'ORDER', details: { missing: ['amount'] } };
    expect(await alert(redis, a)).toEqual({ sent: true, count: 1 });
    expect(await alert(redis, a)).toEqual({ sent: false, count: 2 });
    expect(await alert(redis, a)).toEqual({ sent: false, count: 3 });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ level: 'warn', msg: 'alert', code: 'MISSING_COLUMNS', storeId: 's1', count: 1 });
  });

  it('不同店铺、不同报表类型各自发送；info 级别照常输出', async () => {
    const lines: string[] = [];
    restore = setLogSink((l) => lines.push(l));
    const redis = fakeRedis();
    expect((await alert(redis, { code: 'ROW_ERROR_RATE', storeId: 's1', kind: 'ORDER' })).sent).toBe(true);
    expect((await alert(redis, { code: 'ROW_ERROR_RATE', storeId: 's2', kind: 'ORDER' })).sent).toBe(true);
    expect((await alert(redis, { code: 'ROW_ERROR_RATE', storeId: 's1', kind: 'BILL' })).sent).toBe(true);
    expect((await alert(redis, { code: 'UNKNOWN_COLUMNS', level: 'info', storeId: 's1', kind: 'ORDER' })).sent).toBe(true);
    expect(lines.map((l) => (JSON.parse(l) as { level: string }).level)).toEqual(['warn', 'warn', 'warn', 'info']);
  });
});
