import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { alert } from '../../shared/alert.js';
import { log } from '../../shared/log.js';
import { tenantScope } from '../../shared/tenant/scope.js';
import { buildAliasMap, scanForLeaks, toAliased } from '../alias.js';
import { runChecks } from '../checks/index.js';
import { now as clockNow, type DiagnosisDeps } from '../deps.js';
import { gatherInputs } from '../gather.js';
import { buildRewriteHint, buildUserPayload, OUTPUT_JSON_SCHEMA, SYSTEM_PROMPT } from '../llm/prompt.js';
import { LlmError } from '../llm/provider.js';
import { advanceRun, getRun } from '../repo/run.repo.js';
import { renderLlmReport } from '../report/render.js';
import { renderTemplateReport } from '../report/template.js';
import { validateLlmOutput, type LlmOutput, type ValidationFailure } from '../report/validate.js';
import type { Report } from '../types.js';

/**
 * 体检任务（007 T024、contracts/llm.md）：
 * 1. 校验 run 属于 payload 中的租户；QUEUED → GATHERING；取数 → 清单，保存结论
 * 2. → WRITING；代号化，发送前扫描真实名称（命中则告警 LLM_ALIAS_LEAK、改用模板）
 * 3. 按配置顺序调用模型：输出不合格时同一个模型重写一次；模型出错换下一个；
 *    预算从发起体检（createdAt，含排队）算起 55 秒，到时立即改用模板，不再发起新的调用
 * 4. 采用的输出渲染为报告，否则用模板；每次校验结果写入 validationLog
 * 5. 同一事务中写报告、DONE；手动体检且（模型生成 或 两次校验都不合格）时扣次数（charged）
 * 6. 未预期的错误 → FAILED（不扣次数）并告警
 */
export const runPayload = z.object({ tenantId: z.string().min(1), runId: z.string().min(1) });

const DEFAULT_BUDGET_MS = 55_000;
const DEFAULT_LLM_TIMEOUT_MS = 25_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

type LogEntry = { provider: string; attempt: number; passed: boolean; failures: ValidationFailure[] } | { provider: string; attempt: number; error: string };

export async function runDiagnosis(deps: DiagnosisDeps, raw: unknown): Promise<'DONE' | 'FAILED' | 'SKIPPED'> {
  const p = runPayload.parse(raw);
  const scope = tenantScope(p.tenantId);
  const run = await getRun(deps.db, scope, p.runId);
  if (!run) return 'SKIPPED'; // run 不属于这个租户或已删除
  if (!(await advanceRun(deps.db, scope, run.id, ['QUEUED'], { status: 'GATHERING', startedAt: clockNow(deps) }))) return 'SKIPPED';
  const started = Date.now();
  try {
    // 开始时读取一次当前生效的模型配置，体检进行中修改配置不影响本次（008 FR-009）
    const providers = await deps.llm.load();
    const deadline = run.createdAt.getTime() + (deps.budgetMs ?? DEFAULT_BUDGET_MS);
    const period = { from: ymd(run.periodFrom), to: ymd(run.periodTo), days: Math.round((run.periodTo.getTime() - run.periodFrom.getTime()) / 86_400_000) + 1 };
    const compare = run.compareFrom && run.compareTo ? { from: ymd(run.compareFrom), to: ymd(run.compareTo) } : null;
    const g = await gatherInputs(deps, p.tenantId, run.storeIds, period, compare, clockNow(deps));
    const findings = runChecks(g.input);
    const aliasMap = buildAliasMap(findings, g.storeIds.map((id) => ({ id, name: g.storeNames.get(id) ?? id, platformLabel: g.storePlatforms.get(id) ?? '' })));
    await advanceRun(deps.db, scope, run.id, ['GATHERING'], { status: 'WRITING', findings: findings as unknown as Prisma.InputJsonValue, aliasMap: aliasMap as unknown as Prisma.InputJsonValue, rebuildingStoreIds: g.rebuildingStoreIds });

    const reportPeriod: Report['period'] = { from: period.from, to: period.to, ...(compare ? { compareFrom: compare.from, compareTo: compare.to } : {}) };
    const user = buildUserPayload(toAliased(findings, aliasMap), period.days, compare !== null);
    const logEntries: LogEntry[] = [];
    let adopted: { out: LlmOutput; provider: string } | null = null;
    let validationFailed = false;

    const leaks = scanForLeaks(user, aliasMap);
    if (leaks.length > 0) {
      await alert(deps.redis, { code: 'LLM_ALIAS_LEAK', tenantId: p.tenantId, details: { count: leaks.length } });
    } else {
      outer: for (const provider of providers) {
        let hint = '';
        for (const attempt of [1, 2]) {
          const remaining = deadline - clockNow(deps).getTime();
          if (remaining <= 1000) break outer;
          try {
            const res = await provider.complete({ system: SYSTEM_PROMPT, user: user + hint, jsonSchema: OUTPUT_JSON_SCHEMA, timeoutMs: Math.min(deps.llmTimeoutMs ?? DEFAULT_LLM_TIMEOUT_MS, remaining) });
            const v = validateLlmOutput(res.text, { findings, aliasMap, periodDays: period.days });
            logEntries.push({ provider: provider.name, attempt, passed: v.ok, failures: v.failures });
            if (v.ok && v.output) {
              adopted = { out: v.output, provider: provider.name };
              break outer;
            }
            if (attempt === 2) {
              validationFailed = true;
              break outer;
            }
            hint = buildRewriteHint(v.failures);
          } catch (e) {
            const code = e instanceof LlmError ? e.code : 'UNKNOWN';
            logEntries.push({ provider: provider.name, attempt, error: code });
            if (code === 'CONFIG') await alert(deps.redis, { code: 'LLM_CONFIG_ERROR', details: { provider: provider.name } });
            if (code === 'URL_BLOCKED') await alert(deps.redis, { code: 'LLM_URL_BLOCKED', details: { provider: provider.name } });
            continue outer; // 换下一个模型
          }
        }
      }
    }

    const t = clockNow(deps);
    let report: Report;
    try {
      report = adopted ? renderLlmReport(adopted.out, { findings, aliasMap, period: reportPeriod, storeNames: g.storeNames, now: t }) : renderTemplateReport(findings, { period: reportPeriod, storeNames: g.storeNames, now: t });
    } catch {
      // 还原失败（理论上校验已拦下）：退回模板
      adopted = null;
      report = renderTemplateReport(findings, { period: reportPeriod, storeNames: g.storeNames, now: t });
    }
    const generator = adopted ? 'LLM' : 'TEMPLATE';
    const templateReason = adopted ? null : validationFailed ? 'VALIDATION_FAILED' : 'LLM_UNAVAILABLE';
    const shouldCharge = run.trigger === 'MANUAL' && (generator === 'LLM' || templateReason === 'VALIDATION_FAILED');

    await deps.db.$transaction(async (tx) => {
      const charged = shouldCharge ? (await deps.quota.consumeAiDiagnosis(scope, tx)).ok : false;
      await advanceRun(tx, scope, run.id, ['WRITING'], {
        status: 'DONE',
        report: report as unknown as Prisma.InputJsonValue,
        generator,
        templateReason,
        provider: adopted?.provider ?? null,
        charged,
        validationLog: logEntries as unknown as Prisma.InputJsonValue,
        finishedAt: t,
      });
    });
    log('info', 'diagnosis.done', { tenantId: p.tenantId, runId: run.id, generator, duration_ms: Date.now() - started, total_ms: t.getTime() - run.createdAt.getTime() });
    if (deps.onReportDone) await deps.onReportDone(scope, run.id).catch((e: unknown) => log('warn', 'diagnosis.push-failed', { runId: run.id, error: e instanceof Error ? e.name : 'unknown' }));
    return 'DONE';
  } catch (e) {
    await advanceRun(deps.db, scope, run.id, ['QUEUED', 'GATHERING', 'WRITING'], { status: 'FAILED', failureCode: e instanceof Error ? e.name : 'UNKNOWN', charged: false, finishedAt: clockNow(deps) });
    await alert(deps.redis, { code: 'DIAGNOSIS_FAILED', tenantId: p.tenantId, details: { error: e instanceof Error ? e.name : 'unknown' } });
    log('error', 'diagnosis.failed', { tenantId: p.tenantId, runId: run.id, error: e instanceof Error ? e.message : 'unknown' });
    return 'FAILED';
  }
}
