import type { Redis } from '../../../src/shared/redis.js';

/** 带可控时钟的内存 Redis：只实现登录流程用到的命令（get/set NX EX/incr/expire/ttl/del） */
export function clockRedis(): { redis: Redis; advance(sec: number): void } {
  let now = 0;
  const store = new Map<string, { v: string; exp: number | null }>();
  const live = (k: string) => {
    const e = store.get(k);
    if (e && e.exp !== null && e.exp <= now) store.delete(k);
    return store.get(k);
  };
  const redis = {
    async get(k: string) {
      return live(k)?.v ?? null;
    },
    async set(k: string, v: string, ...args: Array<string | number>) {
      if (args.includes('NX') && live(k)) return null;
      const i = args.indexOf('EX');
      store.set(k, { v, exp: i >= 0 ? now + Number(args[i + 1]) : null });
      return 'OK';
    },
    async incr(k: string) {
      const e = live(k);
      const n = Number(e?.v ?? '0') + 1;
      store.set(k, { v: String(n), exp: e?.exp ?? null });
      return n;
    },
    async expire(k: string, sec: number) {
      const e = live(k);
      if (e) e.exp = now + sec;
      return e ? 1 : 0;
    },
    async ttl(k: string) {
      const e = live(k);
      if (!e) return -2;
      return e.exp === null ? -1 : e.exp - now;
    },
    async del(...ks: string[]) {
      ks.forEach((k) => store.delete(k));
      return ks.length;
    },
  } as unknown as Redis;
  return { redis, advance: (sec) => void (now += sec) };
}
