import type { Tx } from '../shared/db.js';
import { HttpError } from '../shared/http-error.js';

/** 平台配置的分块（008 data-model §2） */
export type ConfigKey = 'llm' | 'plans';

export const conflictError = () => new HttpError(409, 'CONFIG_CONFLICT', '配置已被他人修改，请刷新后重试');

/** 当前版本号；没有记录时为 0（模型配置 0 表示尚未在后台保存过，使用环境变量） */
export async function currentVersion(tx: Tx, key: ConfigKey): Promise<number> {
  return (await tx.platformConfig.findUnique({ where: { key }, select: { version: true } }))?.version ?? 0;
}

/**
 * 在写操作的事务内调用（008 research R7）：与 expected 不一致抛 409，一致则加一。
 * 用条件更新保证并发的两个事务只有一个成功；第一次保存时创建记录（并发创建由主键冲突兜底）。
 */
export async function bumpVersion(tx: Tx, key: ConfigKey, expected: number, operatorId: string): Promise<number> {
  if (expected === 0) {
    const exists = await tx.platformConfig.findUnique({ where: { key }, select: { version: true } });
    if (exists) throw conflictError();
    try {
      await tx.platformConfig.create({ data: { key, version: 1, updatedBy: operatorId } });
    } catch {
      throw conflictError();
    }
    return 1;
  }
  const r = await tx.platformConfig.updateMany({ where: { key, version: expected }, data: { version: expected + 1, updatedBy: operatorId } });
  if (r.count !== 1) throw conflictError();
  return expected + 1;
}
