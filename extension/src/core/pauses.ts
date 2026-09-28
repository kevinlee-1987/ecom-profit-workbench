import { rulesFor } from '@pdd-profit/platform-rules';
import { getLocal, updateLocal } from '../storage/local';
import { targetKey, type Platform, type ReportKind } from './adapter';
import { pluginVersion } from './version';

/**
 * 暂停（002 data-model §A）：
 * - 某家店的某一类：脱敏自检不通过、疑似改版、服务端检出个人信息。插件版本或规则版本变化后自动解除；卖家也可以点「重试」
 * - 整家店：服务端报告店铺与绑定不一致，刷新绑定关系前不再同步
 */
export const kindKey = (storeId: string, kind: ReportKind, subKind?: string): string => `${storeId}|${targetKey({ kind, ...(subKind ? { subKind } : {}) })}`;

/** 暂停时记下这家店所在平台的规则版本（009：规则按平台） */
export async function pauseKind(platform: Platform, storeId: string, kind: ReportKind, subKind: string | undefined, code: string, now: Date = new Date()): Promise<void> {
  const key = kindKey(storeId, kind, subKind);
  await updateLocal('scheduler', (s) => ({ ...s, pausedKinds: { ...s.pausedKinds, [key]: { code, at: now.toISOString(), rulesVersion: rulesFor(platform).RULES_VERSION, pluginVersion: pluginVersion() } } }));
}

export async function clearKindPause(key: string): Promise<void> {
  await updateLocal('scheduler', (s) => {
    const { [key]: _removed, ...rest } = s.pausedKinds;
    return { ...s, pausedKinds: rest };
  });
}

/** 这一类是否暂停中；暂停时的版本和现在不同则自动解除 */
export async function isKindPaused(platform: Platform, storeId: string, kind: ReportKind, subKind?: string): Promise<boolean> {
  const key = kindKey(storeId, kind, subKind);
  const p = (await getLocal('scheduler')).pausedKinds[key];
  if (!p) return false;
  if (p.rulesVersion !== rulesFor(platform).RULES_VERSION || p.pluginVersion !== pluginVersion()) {
    await clearKindPause(key);
    return false;
  }
  return true;
}

export async function pauseStore(storeId: string, code: string, now: Date = new Date()): Promise<void> {
  await updateLocal('scheduler', (s) => ({ ...s, pausedStores: { ...s.pausedStores, [storeId]: { code, at: now.toISOString() } } }));
}

export async function clearStorePause(storeId: string): Promise<void> {
  await updateLocal('scheduler', (s) => {
    const { [storeId]: _removed, ...rest } = s.pausedStores;
    return { ...s, pausedStores: rest };
  });
}
