import { z } from 'zod';
import { isPlatform } from '../../platforms/index.js';

/**
 * 插件远程配置（002 contracts/server-api.md、003 T066）。
 * 取值来自环境变量，未设置时用 002 research R7 的默认间隔；运营方改环境变量后重启 web 生效。
 */
export interface ExtensionConfig {
  minVersion: string;
  disabledKinds: string[];
  intervals: { regularMinMinutes: number; regularMaxMinutes: number; promoMinutes: number; realtimeMinutes: number };
}

export const DEFAULT_INTERVALS: ExtensionConfig['intervals'] = { regularMinMinutes: 120, regularMaxMinutes: 240, promoMinutes: 60, realtimeMinutes: 15 };

const intervals = z
  .object({
    regularMinMinutes: z.number().int().min(15),
    regularMaxMinutes: z.number().int().min(15),
    promoMinutes: z.number().int().min(15),
    realtimeMinutes: z.number().int().min(5),
  })
  .partial()
  .strict();

/** `KIND[:SUB]` 对所有平台生效；`PLATFORM/KIND[:SUB]` 只对这个平台生效（009，平台来自注册表） */
const KIND = /^(?:([A-Z]+)\/)?(ORDER|BILL|PROMO|PRODUCT)(:[A-Z_]+)?$/;
const validKind = (k: string): boolean => {
  const m = KIND.exec(k);
  return m !== null && (m[1] === undefined || isPlatform(m[1]));
};

export function getExtensionConfig(env: NodeJS.ProcessEnv = process.env): ExtensionConfig {
  const minVersion = env['EXTENSION_MIN_VERSION']?.trim() || '0.0.0';
  if (!/^\d+\.\d+\.\d+$/.test(minVersion)) throw new Error('EXTENSION_MIN_VERSION 必须是 x.y.z');
  const disabledKinds = (env['EXTENSION_DISABLED_KINDS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const bad = disabledKinds.filter((k) => !validKind(k));
  if (bad.length > 0) throw new Error(`EXTENSION_DISABLED_KINDS 中有无法识别的类别：${bad.join('、')}`);
  const raw = env['EXTENSION_INTERVALS_JSON'];
  const merged = { ...DEFAULT_INTERVALS, ...(raw ? intervals.parse(JSON.parse(raw)) : {}) };
  if (merged.regularMaxMinutes < merged.regularMinMinutes) throw new Error('regularMaxMinutes 不能小于 regularMinMinutes');
  return { minVersion, disabledKinds, intervals: merged };
}
