import type { Finding, Report } from '../types.js';
import { factTexts, fill, insufficientOf, refsIn, sortIssues } from './render.js';

/**
 * 模板报告（007 T012、research R7）：模型不可用或两次输出都不合格时使用。
 * 每个结论用清单项的固定句式（contracts/checks.md「模板句式」列）生成一条，按严重程度排序；报告标注「模板生成」。
 */
export const CHECK_TITLES: Record<string, string> = {
  'profit.trend': '综合利润下降',
  'profit.lossProducts': '有商品在亏钱',
  'profit.costCoverage': '成本不完整',
  'profit.sellerFee': '面单包材未设置',
  'roi.lossPlans': '推广计划在亏钱',
  'roi.lossWithoutPromo': '商品不推广也亏损',
  'roi.nearBreakeven': '推广计划接近保本',
  'conv.lowPayConv': '商品支付转化偏低',
  'conv.trend': '支付转化率下降',
  'after.highRefund': '商品退款率偏高',
  'after.trend': '退款率上升',
  'data.syncStale': '数据同步超时',
  'data.variance': '费用预估偏差大',
  'data.rebuilding': '利润正在重算',
};

export const CHECK_SUGGESTIONS: Record<string, string> = {
  'profit.trend': '对比上期查看销售额、推广费和各项费用的变化，先找出下降最多的商品或费用项。',
  'profit.lossProducts': '逐个检查亏损商品的售价、成本和推广花费，考虑调价或减少推广。',
  'profit.costCoverage': '在成本表中补录缺失商品的成本，利润才能算准。',
  'profit.sellerFee': '在「面单包材」设置中填写每单面单费和包材赠品成本。',
  'roi.lossPlans': '在平台的推广后台把这些计划的目标 ROI 调到不低于保本 ROI，或降低出价、暂停效果最差的计划。',
  'roi.lossWithoutPromo': '先检查这些商品的成本和售价，不推广也亏损时加大推广只会亏得更多。',
  'roi.nearBreakeven': '关注这些计划，出价再高一点就会开始亏钱。',
  'conv.lowPayConv': '检查这些商品的主图、价格、评价和详情页，找出流量进来却不下单的原因。',
  'conv.trend': '对比上期检查价格、活动和评价变化，找出转化下降的原因。',
  'after.highRefund': '查看这些商品的退款原因，重点检查质量、描述是否相符和发货时效。',
  'after.trend': '查看近期退款原因的变化，找出集中的问题商品。',
  'data.syncStale': '检查插件是否在运行、平台后台是否仍在登录状态。',
  'data.variance': '检查费率规则设置，必要时在「费率」中按实际账单调整。',
  'data.rebuilding': '等重算完成后再看一次报告。',
};

export function renderTemplateReport(findings: readonly Finding[], ctx: { period: Report['period']; storeNames: Map<string, string>; now: Date }): Report {
  const facts = factTexts(findings);
  const problems = findings.filter((f) => f.severity !== 'OK' && f.severity !== 'INSUFFICIENT_DATA');
  const high = problems.filter((f) => f.severity === 'HIGH').length;
  const medium = problems.filter((f) => f.severity === 'MEDIUM').length;
  return {
    summary: problems.length === 0 ? '本期没有发现明显问题。' : `本期发现 ${high} 个高风险、${medium} 个中风险问题。`,
    issues: sortIssues(
      problems.map((f) => ({
        checkId: f.checkId,
        severity: f.severity,
        title: CHECK_TITLES[f.checkId] ?? f.checkId,
        explanation: fill(f.template, facts),
        suggestion: CHECK_SUGGESTIONS[f.checkId] ?? '',
        factKeys: refsIn(f.template),
      })),
    ),
    insufficient: insufficientOf(findings, ctx.storeNames),
    period: ctx.period,
    generator: 'TEMPLATE',
    generatedAt: ctx.now.toISOString(),
  };
}
