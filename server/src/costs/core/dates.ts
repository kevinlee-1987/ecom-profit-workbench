/** 日期工具：数据库中的 @db.Date 读出来是 UTC 零点的 Date */
export const ymd = (d: Date): string => d.toISOString().slice(0, 10);
export const dateOf = (s: string): Date => new Date(`${s}T00:00:00Z`);
/** 「今天」按 Asia/Shanghai 切分 */
export const todayShanghai = (now: Date = new Date()): string => new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
