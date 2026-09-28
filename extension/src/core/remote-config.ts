import { getLocal, updateLocal } from '../storage/local';
import { DEFAULT_REMOTE_CONFIG, type RemoteConfig } from '../storage/types';
import { targetKey, type Platform, type ReportKind } from './adapter';
import { api } from './api-client';
import { log } from './log';
import { compareVersion, pluginVersion } from './version';

/**
 * 远程配置（002 T013、contracts/server-api.md）：每 6 小时拉一次，结果写入 SchedulerState。
 * - minVersion：当前版本更低时停止所有上传，提示升级（FR-022）
 * - disabledKinds：服务端可以远程停用某类采集（平台改版时先停掉止损），格式 `KIND` 或 `KIND:SUB`（所有平台），
 *   或 `PLATFORM/KIND`、`PLATFORM/KIND:SUB`（只停这个平台，009）
 * - intervals：各闹钟的间隔
 * 拉取失败时沿用上一次的结果；从来没拉到过时用默认值。
 */
export const REFRESH_MS = 6 * 3_600_000;

export async function currentConfig(): Promise<RemoteConfig> {
  return (await getLocal('scheduler')).remoteConfig ?? DEFAULT_REMOTE_CONFIG;
}

/** 超过 6 小时（或 force）才真正请求；返回当前生效的配置 */
export async function refreshRemoteConfig(now: Date = new Date(), force = false): Promise<RemoteConfig> {
  const s = await getLocal('scheduler');
  const fresh = s.remoteConfigFetchedAt && now.getTime() - new Date(s.remoteConfigFetchedAt).getTime() < REFRESH_MS;
  if (fresh && !force && s.remoteConfig) return s.remoteConfig;
  try {
    const cfg = await api.config();
    await updateLocal('scheduler', (v) => ({ ...v, remoteConfig: cfg, remoteConfigFetchedAt: now.toISOString() }));
    return cfg;
  } catch (e) {
    log('warn', { event: 'remote-config.failed', code: e instanceof Error ? e.name : 'unknown' });
    return s.remoteConfig ?? DEFAULT_REMOTE_CONFIG;
  }
}

export function isUploadBlocked(cfg: RemoteConfig, version: string = pluginVersion()): boolean {
  return compareVersion(version, cfg.minVersion) < 0;
}

export function isKindDisabled(cfg: RemoteConfig, platform: Platform, kind: ReportKind, subKind?: string): boolean {
  const key = targetKey({ kind, ...(subKind ? { subKind } : {}) });
  return [kind, key, `${platform}/${kind}`, `${platform}/${key}`].some((k) => cfg.disabledKinds.includes(k));
}
