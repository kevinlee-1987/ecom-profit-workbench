import { z } from 'zod';
import { ALIAS_PATTERN, knownAlias } from '../alias.js';
import type { AliasMap, Finding } from '../types.js';

/**
 * 模型输出校验（007 T011、contracts/llm.md 第 4 节）：六条规则全部通过才采用。
 * 模型引用数字只能写占位符 {Fn}；数字由系统填入，所以校验只需确认「没有裸数字」（research R3）。
 */
export const llmOutputSchema = z.object({
  summary: z.string().min(1).max(120),
  issues: z
    .array(
      z.object({
        checkId: z.string().min(1).max(60),
        title: z.string().min(1).max(30),
        explanation: z.string().max(200),
        suggestion: z.string().max(200),
        factRefs: z.array(z.string().max(10)).max(60).default([]),
      }),
    )
    .max(12),
});
export type LlmOutput = z.infer<typeof llmOutputSchema>;

export type FailureCode = 'SCHEMA' | 'RAW_NUMBER' | 'UNKNOWN_REF' | 'UNKNOWN_ALIAS' | 'WRITE_CLAIM' | 'MISSING_HIGH';
export interface ValidationFailure {
  code: FailureCode;
  detail: string;
}

/** 写操作表述词表（只给建议，不声称替卖家执行任何操作） */
export const WRITE_CLAIM_WORDS = ['已为你', '已帮你', '已调整', '已修改', '已暂停', '已关闭', '已开启', '已提高', '已降低', '已下架', '已改价', '帮你调', '为你调'] as const;

const PLACEHOLDER = /\{(F\d+)\}/g;

/** 模型可能把 JSON 包在 ```json 代码块里 */
export function extractJson(text: string): string {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  return (m?.[1] ?? text).trim();
}

export function validateLlmOutput(text: string, ctx: { findings: readonly Finding[]; aliasMap: AliasMap; periodDays: number }): { ok: boolean; failures: ValidationFailure[]; output?: LlmOutput } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch {
    return { ok: false, failures: [{ code: 'SCHEMA', detail: '输出不是合法的 JSON' }] };
  }
  const r = llmOutputSchema.safeParse(parsed);
  if (!r.success) return { ok: false, failures: [{ code: 'SCHEMA', detail: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；') }] };
  const out = r.data;
  const failures: ValidationFailure[] = [];
  const keys = new Set(ctx.findings.flatMap((f) => f.facts.map((x) => x.key)));
  const checkIds = new Set(ctx.findings.map((f) => f.checkId));
  const texts: Array<[string, string]> = [['summary', out.summary], ...out.issues.flatMap((i, n): Array<[string, string]> => [[`issues[${n}].title`, i.title], [`issues[${n}].explanation`, i.explanation], [`issues[${n}].suggestion`, i.suggestion]])];

  for (const [where, t] of texts) {
    // 2 RAW_NUMBER：去掉占位符、代号和「近 {统计期} 天」后不能再有数字（全角数字同样算）
    const bare = t
      .replace(PLACEHOLDER, '')
      .replace(ALIAS_PATTERN, '')
      .replace(new RegExp(`近\\s*${ctx.periodDays}\\s*天`, 'g'), '');
    const digit = /[0-9０-９]+/.exec(bare);
    if (digit) failures.push({ code: 'RAW_NUMBER', detail: `${where} 中出现了数字「${digit[0]}」，引用数字只能写占位符` });
    // 3 UNKNOWN_REF：占位符必须在本次 Fact 列表中
    for (const m of t.matchAll(PLACEHOLDER)) if (!keys.has(m[1] as string)) failures.push({ code: 'UNKNOWN_REF', detail: `${where} 引用了不存在的 {${m[1]}}` });
    // 4 UNKNOWN_ALIAS：代号必须在本次代号表中
    for (const m of t.matchAll(ALIAS_PATTERN)) if (!knownAlias(ctx.aliasMap, m[0])) failures.push({ code: 'UNKNOWN_ALIAS', detail: `${where} 中的「${m[0]}」不在代号表中` });
    // 5 WRITE_CLAIM
    for (const w of WRITE_CLAIM_WORDS) if (t.includes(w)) failures.push({ code: 'WRITE_CLAIM', detail: `${where} 中出现「${w}」：只能给建议，不能声称已经执行操作` });
  }
  for (const [n, i] of out.issues.entries()) {
    for (const k of i.factRefs) if (!keys.has(k)) failures.push({ code: 'UNKNOWN_REF', detail: `issues[${n}].factRefs 中的 ${k} 不存在` });
    if (!checkIds.has(i.checkId)) failures.push({ code: 'UNKNOWN_REF', detail: `issues[${n}].checkId「${i.checkId}」不存在` });
  }
  // 6 MISSING_HIGH：每个高风险结论都要被某个 issue 引用
  const cited = new Set(out.issues.map((i) => i.checkId));
  for (const f of ctx.findings) if (f.severity === 'HIGH' && !cited.has(f.checkId)) failures.push({ code: 'MISSING_HIGH', detail: `高风险结论 ${f.checkId} 没有写进报告` });

  const unique = failures.filter((f, i) => failures.findIndex((x) => x.code === f.code && x.detail === f.detail) === i);
  return unique.length === 0 ? { ok: true, failures: [], output: out } : { ok: false, failures: unique, output: out };
}
