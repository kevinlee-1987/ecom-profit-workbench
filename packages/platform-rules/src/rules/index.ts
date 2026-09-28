import { PDD_RULES } from './pdd.js';
import { TAOBAO_RULES } from './taobao.js';
import type { PlatformRules } from './types.js';

export type { ColumnSet, PlatformRules, StripSpec } from './types.js';
export type { PddReportKey } from './pdd.js';

export const RULE_PLATFORMS = ['PDD', 'TAOBAO'] as const;
export type RulePlatform = (typeof RULE_PLATFORMS)[number];

const RULES: Record<RulePlatform, PlatformRules> = { PDD: PDD_RULES, TAOBAO: TAOBAO_RULES };

/** 按平台取规则；未知平台抛错（新增平台要先在这里登记） */
export function rulesFor(platform: string): PlatformRules {
  const r = (RULES as Record<string, PlatformRules | undefined>)[platform];
  if (!r) throw new Error(`没有平台 ${platform} 的报表规则`);
  return r;
}
