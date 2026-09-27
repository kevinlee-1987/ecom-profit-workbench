import { D, fmtMoney, fmtPct, fmtRoi } from '../../shared/decimal.js';
import type { Category, Fact, FactKind, Finding, Severity, SubjectRef } from '../types.js';

/**
 * 清单函数的小工具：先用局部序号 {#0}、{#1} 引用本 Finding 的 Fact，runChecks 再统一编号为 F1、F2…（contracts/checks.md 第 6 节）。
 * Fact.text 用 005 的格式化函数生成，是报告中唯一允许出现的数字。
 */
export type DraftFact = Omit<Fact, 'key'>;
export type DraftFinding = Omit<Finding, 'facts'> & { facts: DraftFact[] };

export function fmt(kind: FactKind, raw: string): string {
  switch (kind) {
    case 'money':
      return `${fmtMoney(D(raw))} 元`;
    case 'roi':
      return fmtRoi(D(raw));
    case 'pct':
      return fmtPct(D(raw));
    case 'count':
      return raw;
    case 'days':
      return `${raw} 天`;
    case 'date':
      return raw || '从未';
  }
}

/** 收集一个 Finding 的 Fact；add 返回模板中引用它的写法 */
export class FactList {
  readonly facts: DraftFact[] = [];

  add(kind: FactKind, raw: string | number, label: string, subject?: SubjectRef): string {
    const r = String(raw);
    this.facts.push({ kind, raw: r, text: fmt(kind, r), label, ...(subject ? { subject } : {}) });
    return `{#${this.facts.length - 1}}`;
  }
}

export function finding(p: {
  checkId: string;
  category: Category;
  storeId: string | null;
  severity: Severity;
  subjects?: SubjectRef[];
  facts?: FactList;
  template: string;
  insufficientReason?: string;
}): DraftFinding {
  return {
    checkId: p.checkId,
    category: p.category,
    storeId: p.storeId,
    severity: p.severity,
    subjects: p.subjects ?? [],
    facts: p.facts?.facts ?? [],
    template: p.template,
    ...(p.insufficientReason ? { insufficientReason: p.insufficientReason } : {}),
  };
}

export const ok = (checkId: string, category: Category, storeId: string | null): DraftFinding => finding({ checkId, category, storeId, severity: 'OK', template: '' });

export const insufficient = (checkId: string, category: Category, storeId: string | null, reason: string): DraftFinding =>
  finding({ checkId, category, storeId, severity: 'INSUFFICIENT_DATA', template: reason, insufficientReason: reason });

/** 中位数（整数列表） */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}
