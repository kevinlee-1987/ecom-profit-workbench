import type { DiagnosisDeps, DiagnosisQuota } from '../../../src/diagnosis/deps.js';
import { FakeLlmProvider, type FakeStep } from '../../../src/diagnosis/llm/fake.js';
import { staticLlm, type LlmRequest } from '../../../src/diagnosis/llm/provider.js';
import { DbQuotaChecker } from '../../../src/tenancy/quota.js';
import { PlanVisibleRangeProvider } from '../../../src/tenancy/visible-from.js';
import { makeDashEnv, seedCatalog, seedDaily, seedPlans, seedProductBreakeven, seedSync, type DashEnv } from '../dashboard/builders.js';

/**
 * 007 T003：在 006 的测试数据基础上构造体检场景。时钟固定为 2026-09-27 12:00（北京时间），7 天统计期为 09-20～09-26。
 * 店铺 1：两个亏钱计划（估算亏损合计 480）、订单报表 25 小时未同步、有商品日数据；店铺 2：没有商品日数据。
 */
export const NOW = new Date('2026-09-27T04:00:00Z');
const H = 3_600_000;

export async function seedDiagnosis(opts: { plan?: string } = {}): Promise<DashEnv> {
  // 套餐生效时间固定在过去，避免与测试时钟（NOW）冲突
  const env = await makeDashEnv(2, { plan: opts.plan ?? 'BETA' });
  const [s1, s2] = env.stores as [string, string];
  await seedCatalog(env, s1, 'P1', '保温杯');
  await seedCatalog(env, s1, 'P2', '雨伞');
  await seedDaily(env, [
    { storeId: s1, date: '2026-09-22', productId: 'P1', income: '3000', combinedProfit: '300', orderCount: 30 },
    { storeId: s1, date: '2026-09-23', productId: 'P2', income: '1000', combinedProfit: '-120', orderCount: 10 },
    { storeId: s1, date: '2026-09-15', productId: 'P1', income: '3000', combinedProfit: '600', orderCount: 30 },
    { storeId: s2, date: '2026-09-22', productId: 'P9', income: '500', combinedProfit: '50', orderCount: 5 },
  ]);
  await seedPlans(env, [
    { storeId: s1, planId: 'PL1', planName: '搜索-保温杯主推', spend: '1000', gmv: '3000', actualRoi: '3', breakevenRoi: '4', verdict: 'LOSS', estimatedLoss: '250', lossPer100: '25', suggestedMinRoi: '4.00' },
    { storeId: s1, planId: 'PL2', planName: '场景-雨伞', spend: '500', gmv: '750', actualRoi: '1.5', breakevenRoi: '3', verdict: 'LOSS', estimatedLoss: '230', lossPer100: '46', suggestedMinRoi: '3.00' },
  ]);
  await seedProductBreakeven(env, [{ storeId: s1, productId: 'P1' }]);
  await env.deps.db.promoDaily.create({
    data: { tenantId: env.tenantId, storeId: s1, platform: 'PDD', planId: 'PL1', planName: '搜索-保温杯主推', planType: 'SEARCH', productId: 'P1', bizDate: new Date('2026-09-22T00:00:00Z'), spend: '1000', gmv: '3000', sourceBatchId: 'b', sourceExportedAt: new Date(), ruleVersion: 'v' },
  });
  await env.deps.db.productDaily.create({
    data: { tenantId: env.tenantId, storeId: s1, platform: 'PDD', productId: 'P1', bizDate: new Date('2026-09-22T00:00:00Z'), visitors: 1000, orderBuyers: 60, paidBuyers: 50, paidUnits: 50, paidAmount: '3000', sourceBatchId: 'b', sourceExportedAt: new Date(), ruleVersion: 'v' },
  });
  const at = (h: number) => new Date(NOW.getTime() - h * H);
  await seedSync(env, s1, [{ kind: 'ORDER', lastSuccessAt: at(25), lastFailure: { errorCode: 'LOGIN_EXPIRED' } }, { kind: 'BILL', lastSuccessAt: at(1) }, { kind: 'PROMO', lastSuccessAt: at(1) }, { kind: 'PRODUCT', lastSuccessAt: at(1) }]);
  await seedSync(env, s2, (['ORDER', 'BILL', 'PROMO', 'PRODUCT'] as const).map((kind) => ({ kind, lastSuccessAt: at(1) })));
  return env;
}

/** 按 user 里的结论写一份合格的输出：总体判断引用亏损合计，每个结论一条 issue */
export function goodAnswer(req: LlmRequest): string {
  const payload = JSON.parse(req.user.split('\n\n上一次输出')[0] as string) as { period: { days: number }; findings: Array<{ checkId: string; severity: string; subjects: string[]; facts: Array<{ key: string; label: string }> }> };
  const total = payload.findings.find((f) => f.checkId === 'roi.lossPlans')?.facts.find((f) => f.label.endsWith('估算亏损合计'))?.key;
  const seen = new Set<string>();
  return JSON.stringify({
    summary: `近 ${payload.period.days} 天推广合计约亏 {${total}}，请先处理亏钱的计划`,
    issues: payload.findings
      .filter((f) => !seen.has(f.checkId) && seen.add(f.checkId))
      .map((f) => ({ checkId: f.checkId, title: `${f.subjects[0] ?? ''} 需要处理`.trim(), explanation: f.facts[0] ? `关键数据 {${f.facts[0].key}}` : '详见结论', suggestion: '按报告建议逐项处理', factRefs: f.facts.slice(0, 2).map((x) => x.key) })),
  });
}

export const RAW_NUMBER_ANSWER = JSON.stringify({ summary: '合计亏了 480 元', issues: [] });

export function allowAllQuota(): DiagnosisQuota & { consumed: number } {
  const q = {
    consumed: 0,
    peekAiDiagnosis: async () => ({ ok: true, limit: null, used: 0, resetAt: '2026-10-01' }),
    consumeAiDiagnosis: async () => {
      q.consumed++;
      return { ok: true, limit: null, used: q.consumed, resetAt: '2026-10-01' };
    },
    checkAutoDiagnosis: async () => ({ ok: true as const }),
  };
  return q;
}

export function diagnosisDeps(env: DashEnv, over: Partial<DiagnosisDeps> & { script?: FakeStep[][] } = {}) {
  const queued: Array<{ name: string; data: Record<string, unknown>; opts: { jobId: string; priority?: number } }> = [];
  const llm = (over.script ?? [[goodAnswer]]).map((s, i) => new FakeLlmProvider(i === 0 ? 'deepseek' : 'qwen', s));
  const deps: DiagnosisDeps = {
    db: env.deps.db,
    stores: env.deps.stores,
    visible: new PlanVisibleRangeProvider(env.deps.db, () => NOW),
    redis: env.auth.deps.redis,
    queue: { add: async (name, data, opts) => void queued.push({ name, data, opts }) },
    quota: new DbQuotaChecker(env.deps.db, env.auth.deps.redis),
    llm: staticLlm(llm),
    clock: () => NOW,
    ...over,
  };
  return { deps, queued, llm };
}
