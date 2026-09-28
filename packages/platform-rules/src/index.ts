/**
 * 共享规则包（009 contracts/platform-rules.md，原 002 contracts/pdd-rules.md）：插件和服务端对报表格式和个人信息定义的唯一来源。
 * 纯 TypeScript，不依赖任何运行时库，可以同时在 Node 和浏览器 Worker 中运行。
 *
 * - 通用部分：买家个人信息的检测（所有平台共用，插件自检与服务端拒收调用同一个函数）、省份提取、列名规范化
 * - 按平台：每个平台各自的列名、要在本地去掉的列、规则版本（rules/*）
 */
export { normalizeHeader } from './normalize.js';
export { mergePii, PII, scanPii, type PiiResult, type PiiRules } from './pii.js';
export { extractProvince, PROVINCE_NAMES, UNKNOWN_PROVINCE } from './province.js';
export { rulesFor, RULE_PLATFORMS, type ColumnSet, type PlatformRules, type RulePlatform, type StripSpec } from './rules/index.js';
