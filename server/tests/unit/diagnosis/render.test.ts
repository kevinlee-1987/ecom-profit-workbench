import { describe, expect, it } from 'vitest';
import { buildAliasMap } from '../../../src/diagnosis/alias.js';
import { runChecks } from '../../../src/diagnosis/checks/index.js';
import { renderLlmReport } from '../../../src/diagnosis/report/render.js';
import { CHECK_SUGGESTIONS, renderTemplateReport } from '../../../src/diagnosis/report/template.js';
import { SYSTEM_PROMPT } from '../../../src/diagnosis/llm/prompt.js';
import { scanForLeaks, toAliased } from '../../../src/diagnosis/alias.js';
import { validateLlmOutput } from '../../../src/diagnosis/report/validate.js';
import { input, problemInput, store } from '../../fixtures/diagnosis/check-input.js';

const findings = runChecks(problemInput());
const aliasMap = buildAliasMap(findings, [{ id: 's1', name: '旗舰店' }]);
const storeNames = new Map([['s1', '旗舰店']]);
const period = { from: '2026-09-20', to: '2026-09-26', compareFrom: '2026-09-13', compareTo: '2026-09-19' };
const now = new Date('2026-09-27T01:00:00Z');
const allFactTexts = findings.flatMap((f) => f.facts.map((x) => x.text));

/** 报告中的每个数字都要能在某个 Fact.text 里找到（SC-002）；允许「近 7 天」的 7 */
function numbersNotFromFacts(text: string): string[] {
  return (text.match(/-?[\d,]+(\.\d+)?%?/g) ?? []).filter((n) => n !== '7' && !allFactTexts.some((t) => t.includes(n)));
}

describe('009 T031：报告和提示词不写死平台', () => {
  it('模板句式和系统提示词中没有「拼多多」', () => {
    for (const s of [...Object.values(CHECK_SUGGESTIONS), SYSTEM_PROMPT]) expect(s).not.toContain('拼多多');
  });

  it('发给模型的结论带上店铺的平台名，店铺名仍是代号', () => {
    const map = buildAliasMap(findings, [{ id: 's1', name: '旗舰店', platformLabel: '天猫' }]);
    const aliased = toAliased(findings, map).filter((f) => f.store);
    expect(aliased.length).toBeGreaterThan(0);
    for (const f of aliased) expect(f).toMatchObject({ store: '店铺1', platform: '天猫' });
    expect(JSON.stringify(aliased)).not.toContain('旗舰店');
  });

  it('名称恰好与平台名相同（例如店铺名就叫「天猫」）时不算泄露；其他真实名称照样拦住', () => {
    const map = buildAliasMap(findings, [{ id: 's1', name: '天猫', platformLabel: '天猫' }]);
    const payload = JSON.stringify(toAliased(findings, map));
    expect(scanForLeaks(payload, map)).toEqual([]);
    expect(scanForLeaks(`${payload} 天猫旗舰店`, buildAliasMap(findings, [{ id: 's1', name: '天猫旗舰店', platformLabel: '天猫' }]))).toEqual(['天猫旗舰店']);
  });
});

describe('报告渲染（007 T012）', () => {
  it('合格的模型输出：占位符换成 Fact.text，代号换回真实名称，问题按严重程度排序；全部数字来自 Facts', () => {
    const loss = findings.find((f) => f.checkId === 'roi.lossPlans')?.facts.find((x) => x.label === '估算亏损合计')?.key;
    const out = validateLlmOutput(
      JSON.stringify({
        summary: `店铺1 近 7 天推广合计约亏 {${loss}}`,
        issues: [
          { checkId: 'profit.costCoverage', title: '成本不完整', explanation: '有商品缺成本', suggestion: '补录成本', factRefs: [] },
          { checkId: 'roi.lossPlans', title: '计划1 在亏钱', explanation: `计划1、计划2 合计 {${loss}}`, suggestion: '调高目标 ROI', factRefs: [] },
          { checkId: 'data.syncStale', title: '订单数据超时', explanation: '结论可能不完整', suggestion: '检查插件', factRefs: [] },
        ],
      }),
      { findings, aliasMap, periodDays: 7 },
    );
    expect(out.ok).toBe(true);
    const r = renderLlmReport(out.output!, { findings, aliasMap, period, storeNames, now });
    expect(r.summary).toBe('旗舰店 近 7 天推广合计约亏 480.00 元');
    expect(r.issues.map((i) => [i.checkId, i.severity])).toEqual([
      ['roi.lossPlans', 'HIGH'],
      ['data.syncStale', 'HIGH'],
      ['profit.costCoverage', 'MEDIUM'],
    ]);
    expect(r.issues[0]).toMatchObject({ title: '搜索-保温杯主推 在亏钱', explanation: '搜索-保温杯主推、场景-雨伞 合计 480.00 元', factKeys: [loss] });
    const all = [r.summary, ...r.issues.flatMap((i) => [i.title, i.explanation, i.suggestion])].join('\n');
    expect(numbersNotFromFacts(all)).toEqual([]);
  });

  it('模板报告：覆盖全部 HIGH 和 MEDIUM 结论，标注模板生成，数字全部来自 Facts；数据不足的项列在 insufficient', () => {
    const fs = runChecks(input([...problemInput().stores, store({ storeId: 's2', storeName: '二店', hasPromoData: false, funnel: null })]));
    const r = renderTemplateReport(fs, { period, storeNames: new Map([['s1', '旗舰店'], ['s2', '二店']]), now });
    expect(r.generator).toBe('TEMPLATE');
    const problems = fs.filter((f) => f.severity === 'HIGH' || f.severity === 'MEDIUM');
    expect(r.issues.filter((i) => i.severity === 'HIGH' || i.severity === 'MEDIUM')).toHaveLength(problems.length);
    expect(r.summary).toBe(`本期发现 ${fs.filter((f) => f.severity === 'HIGH').length} 个高风险、${problems.filter((f) => f.severity === 'MEDIUM').length} 个中风险问题。`);
    expect(r.issues.find((i) => i.checkId === 'roi.lossPlans' && i.explanation.includes('合计约亏'))?.explanation).toContain('480.00 元');
    expect(r.insufficient.map((x) => [x.checkId, x.storeName])).toEqual([
      ['roi.lossPlans', '二店'],
      ['conv.lowPayConv', '二店'],
    ]);
    // 模板句式中固定的「超过 24 小时」不是数据
    const factsOfAll = fs.flatMap((f) => f.facts.map((x) => x.text));
    for (const i of r.issues) for (const n of i.explanation.replace('超过 24 小时', '').match(/-?[\d,]+(\.\d+)?%?/g) ?? []) expect({ n, ok: factsOfAll.some((t) => t.includes(n)) }).toEqual({ n, ok: true });
  });
});
