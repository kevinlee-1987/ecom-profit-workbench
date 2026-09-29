import type { PlatformRules } from './types.js';

/**
 * 淘宝平台（淘宝店、天猫店）的规则（009）。
 * 【M0 确认】全部留空：列名、要去掉的列、两类店铺的格式是否相同，都要淘宝版 M0 用真实报表确认后填写（009 T034）。
 */
export const TAOBAO_RULES: PlatformRules = {
  RULES_VERSION: '2026-09.1', // 2026-09.1：打码姓名规则只认常见姓氏（009 代码审查）
  COLUMNS: {},
  STRIP: {},
};
