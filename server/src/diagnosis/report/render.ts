import { restore } from '../alias.js';
import { SEVERITY_RANK } from '../checks/index.js';
import type { AliasMap, Finding, Report, ReportIssue, Severity } from '../types.js';
import type { LlmOutput } from './validate.js';

/**
 * 把合格的模型输出渲染成报告（007 T012）：占位符换成 Fact.text、代号换回真实名称、按严重程度排序。
 * 报告里的数字因此全部来自 Facts（SC-002）。
 */
const PLACEHOLDER = /\{(F\d+)\}/g;

export function factTexts(findings: readonly Finding[]): Map<string, string> {
  return new Map(findings.flatMap((f) => f.facts.map((x) => [x.key, x.text] as const)));
}

export function fill(text: string, facts: Map<string, string>): string {
  return text.replace(PLACEHOLDER, (m, k: string) => facts.get(k) ?? m);
}

export const refsIn = (...texts: string[]) => [...new Set(texts.flatMap((t) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1] as string)))];

export function insufficientOf(findings: readonly Finding[], storeNames: Map<string, string>): Report['insufficient'] {
  return findings
    .filter((f) => f.severity === 'INSUFFICIENT_DATA')
    .map((f) => ({ checkId: f.checkId, storeName: f.storeId ? (storeNames.get(f.storeId) ?? null) : null, reason: f.insufficientReason ?? '数据不足' }));
}

/** 同一 checkId 可能有多家店的结论，取最严重的 */
function severityOf(findings: readonly Finding[], checkId: string): Severity {
  const list = findings.filter((f) => f.checkId === checkId).map((f) => f.severity);
  return list.sort((a, b) => (SEVERITY_RANK[a] ?? 9) - (SEVERITY_RANK[b] ?? 9))[0] ?? 'LOW';
}

export const sortIssues = (issues: ReportIssue[]) => issues.map((x, i) => ({ x, i })).sort((a, b) => (SEVERITY_RANK[a.x.severity] ?? 9) - (SEVERITY_RANK[b.x.severity] ?? 9) || a.i - b.i).map(({ x }) => x);

export function renderLlmReport(
  out: LlmOutput,
  ctx: { findings: readonly Finding[]; aliasMap: AliasMap; period: Report['period']; storeNames: Map<string, string>; now: Date },
): Report {
  const facts = factTexts(ctx.findings);
  const text = (t: string) => restore(fill(t, facts), ctx.aliasMap);
  const issues = out.issues.map((i) => ({
    checkId: i.checkId,
    severity: severityOf(ctx.findings, i.checkId),
    title: text(i.title),
    explanation: text(i.explanation),
    suggestion: text(i.suggestion),
    factKeys: [...new Set([...i.factRefs, ...refsIn(i.title, i.explanation, i.suggestion)])],
  }));
  return {
    summary: text(out.summary),
    issues: sortIssues(issues),
    insufficient: insufficientOf(ctx.findings, ctx.storeNames),
    period: ctx.period,
    generator: 'LLM',
    generatedAt: ctx.now.toISOString(),
  };
}
