import { describe, expect, it } from 'vitest';
import { buildAliasMap } from '../../../src/diagnosis/alias.js';
import { runChecks } from '../../../src/diagnosis/checks/index.js';
import { validateLlmOutput, WRITE_CLAIM_WORDS } from '../../../src/diagnosis/report/validate.js';
import { problemInput } from '../../fixtures/diagnosis/check-input.js';

/** 样例中的 Fact：roi.lossPlans 为 F1–F12，profit.costCoverage、data.syncStale 在后面 */
const findings = runChecks(problemInput());
const aliasMap = buildAliasMap(findings, [{ id: 's1', name: '旗舰店' }]);
const key = (checkId: string, label: string) => findings.find((f) => f.checkId === checkId)?.facts.find((x) => x.label === label)?.key as string;
const LOSS = key('roi.lossPlans', '估算亏损合计');
const COV = key('profit.costCoverage', '成本覆盖率');

type Issue = { checkId: string; title: string; explanation: string; suggestion: string; factRefs?: string[] };
const good = (patch: Partial<{ summary: string; issues: Issue[] }> = {}) =>
  JSON.stringify({
    summary: `店铺1 近 7 天推广亏损合计 {${LOSS}}，需要优先处理`,
    issues: [
      { checkId: 'roi.lossPlans', title: '计划1、计划2 在亏钱', explanation: `合计约亏 {${LOSS}}`, suggestion: '把目标 ROI 调到保本以上', factRefs: [LOSS] },
      { checkId: 'data.syncStale', title: '订单数据同步超时', explanation: '结论可能不完整', suggestion: '检查插件运行状态', factRefs: [] },
      { checkId: 'profit.costCoverage', title: '成本不完整', explanation: `成本覆盖率 {${COV}}`, suggestion: '补录成本', factRefs: [COV] },
    ],
    ...patch,
  });
const check = (text: string, periodDays = 7) => validateLlmOutput(text, { findings, aliasMap, periodDays });
const codes = (text: string, periodDays = 7) => check(text, periodDays).failures.map((f) => f.code);

describe('模型输出校验（007 T010，contracts/llm.md 第 4 节）', () => {
  it('合格的输出通过（允许 ```json 代码块包裹）', () => {
    expect(check(good())).toMatchObject({ ok: true, failures: [] });
    expect(check(`\`\`\`json\n${good()}\n\`\`\``).ok).toBe(true);
  });

  it('SCHEMA：不是 JSON、缺字段、title 超过 30 字、issues 超过 12 条', () => {
    expect(codes('我认为你的店铺很好')).toEqual(['SCHEMA']);
    expect(codes(JSON.stringify({ issues: [] }))).toEqual(['SCHEMA']);
    expect(codes(good({ issues: [{ checkId: 'roi.lossPlans', title: '标'.repeat(31), explanation: '', suggestion: '' }] }))).toEqual(['SCHEMA']);
    const many = Array.from({ length: 13 }, () => ({ checkId: 'roi.lossPlans', title: 't', explanation: '', suggestion: '' }));
    expect(codes(good({ issues: many }))).toEqual(['SCHEMA']);
  });

  it('RAW_NUMBER：正文出现裸数字（含全角）失败；占位符与代号中的数字不算；「近 7 天」只在统计期为 7 时放行', () => {
    const withText = (explanation: string) => good({ issues: [{ checkId: 'roi.lossPlans', title: '计划1 在亏钱', explanation, suggestion: 's' }, { checkId: 'data.syncStale', title: 't', explanation: '', suggestion: '' }] });
    expect(codes(withText('合计亏了 250 元'))).toContain('RAW_NUMBER');
    expect(codes(withText('实际 ROI 是保本的 3.5 倍'))).toContain('RAW_NUMBER');
    expect(codes(withText('合计亏了２５０元'))).toContain('RAW_NUMBER');
    expect(codes(withText(`合计 {${LOSS}}，店铺1 的计划2 也在亏`))).toEqual([]);
    expect(codes(good())).toEqual([]);
    expect(codes(good(), 30)).toContain('RAW_NUMBER');
  });

  it('UNKNOWN_REF：占位符、factRefs、checkId 必须存在', () => {
    expect(codes(good({ summary: '合计 {F99}' }))).toContain('UNKNOWN_REF');
    expect(codes(good({ issues: [{ checkId: 'roi.lossPlans', title: 't', explanation: '', suggestion: '', factRefs: ['F999'] }, { checkId: 'data.syncStale', title: 't', explanation: '', suggestion: '' }] }))).toContain('UNKNOWN_REF');
    expect(codes(good({ issues: [{ checkId: 'roi.lossPlans', title: 't', explanation: '', suggestion: '' }, { checkId: 'data.syncStale', title: 't', explanation: '', suggestion: '' }, { checkId: 'made.up', title: 't', explanation: '', suggestion: '' }] }))).toContain('UNKNOWN_REF');
  });

  it('UNKNOWN_ALIAS：出现代号表之外的代号', () => {
    expect(codes(good({ summary: '商品Z 和 计划9 需要关注' }))).toEqual(['UNKNOWN_ALIAS', 'UNKNOWN_ALIAS']);
  });

  it('WRITE_CLAIM：词表中的每个词各一例', () => {
    for (const w of WRITE_CLAIM_WORDS) expect({ w, codes: codes(good({ summary: `${w}处理好了` })) }).toEqual({ w, codes: ['WRITE_CLAIM'] });
  });

  it('MISSING_HIGH：有高风险结论没有被任何 issue 引用', () => {
    expect(codes(good({ issues: [{ checkId: 'roi.lossPlans', title: 't', explanation: '', suggestion: '' }] }))).toEqual(['MISSING_HIGH']);
  });
});
