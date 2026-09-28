import type { AliasedFinding } from '../alias.js';
import type { ValidationFailure } from '../report/validate.js';

/**
 * 发给模型的内容（007 T015、contracts/llm.md 第 2、3 节）。system 为固定文本，改动时同时修改版本号。
 */
export const PROMPT_VERSION = 'diagnosis-2026-09-28';

/** 009：不写死平台；每条结论带店铺所在平台（platform，例如 拼多多、淘宝、天猫），建议按这个平台的后台来写 */
export const SYSTEM_PROMPT = `你是电商经营顾问（提示词版本 ${PROMPT_VERSION}）。请只根据用户给出的「检查结论」为电商卖家写诊断报告；每条结论的 platform 是店铺所在平台，给建议时按这个平台的后台来写。要求：
1. 不补充检查结论里没有的事实，不做推测。
2. 引用任何数字时，必须写占位符，例如 {F12}；不得自己写数字，不得计算，不得改写数字。统计期可以写「近 N 天」，N 就是给定的统计期天数。
3. 店铺、商品、推广计划只用给出的代号称呼（如 店铺1、商品A、计划1）。
4. 只给建议，不得声称已经执行、或将要替卖家执行任何操作。
5. 每个 severity 为 HIGH 的结论都必须写进 issues，issue 的 checkId 与结论一致。
6. 使用简体中文；建议具体、可执行；输出严格符合下面的 JSON 结构，不要输出其他内容：
{"summary": "总体判断，不超过 120 字", "issues": [{"checkId": "对应结论的 checkId", "title": "不超过 30 字", "explanation": "问题与依据，不超过 200 字", "suggestion": "建议，不超过 200 字", "factRefs": ["F12"]}]}
issues 最多 12 条。`;

export const OUTPUT_JSON_SCHEMA = {
  type: 'object',
  required: ['summary', 'issues'],
  properties: {
    summary: { type: 'string', maxLength: 120 },
    issues: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        required: ['checkId', 'title', 'explanation', 'suggestion', 'factRefs'],
        properties: {
          checkId: { type: 'string' },
          title: { type: 'string', maxLength: 30 },
          explanation: { type: 'string', maxLength: 200 },
          suggestion: { type: 'string', maxLength: 200 },
          factRefs: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

export function buildUserPayload(findings: AliasedFinding[], periodDays: number, hasCompare: boolean): string {
  return JSON.stringify({ period: { days: periodDays, hasCompare }, findings });
}

/** 第一次输出不合格时，把失败原因附在 user 末尾要求重写一次 */
export function buildRewriteHint(failures: ValidationFailure[]): string {
  return `\n\n上一次输出没有通过校验，请修正后重新输出完整 JSON：\n${failures.map((f) => `- ${f.code}：${f.detail}`).join('\n')}`;
}
