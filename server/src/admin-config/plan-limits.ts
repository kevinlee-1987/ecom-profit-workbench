import { HttpError } from '../shared/http-error.js';
import type { PlanLimits } from '../tenancy/plans.js';

/**
 * 套餐额度的校验（008 data-model 第 3 节、spec FR-015）：整数；「不限」用 null，只有部分项允许。
 * 上限是防误操作的合理值，不是业务限制。
 */
const RULES: Array<{ key: keyof PlanLimits; label: string; min: number; max: number; unlimited: boolean }> = [
  { key: 'maxStores', label: '店铺数上限', min: 1, max: 1000, unlimited: true },
  { key: 'visibleDays', label: '可查看天数', min: 1, max: 400, unlimited: true },
  { key: 'aiDiagnosisPerMonth', label: '每月手动体检次数', min: 0, max: 100_000, unlimited: true },
  { key: 'autoDiagnosisPerWeek', label: '每周自动体检次数', min: 0, max: 100, unlimited: false },
  { key: 'rebuildPerMonth', label: '每月全量重算次数', min: 0, max: 100_000, unlimited: true },
  { key: 'uploadsPerHourPerStore', label: '每店每小时上传次数', min: 1, max: 10_000, unlimited: false },
];

export function validatePlanLimits(input: unknown): PlanLimits {
  if (typeof input !== 'object' || input === null) throw new HttpError(400, 'VALIDATION', '请填写套餐额度');
  const src = input as Record<string, unknown>;
  const out: Partial<Record<keyof PlanLimits, number | null>> = {};
  const problems: string[] = [];
  for (const r of RULES) {
    const v = src[r.key];
    if (v === null && r.unlimited) out[r.key] = null;
    else if (typeof v === 'number' && Number.isInteger(v) && v >= r.min && v <= r.max) out[r.key] = v;
    else problems.push(`${r.label}必须是 ${r.min}–${r.max} 的整数${r.unlimited ? '或不限' : ''}`);
  }
  if (problems.length > 0) throw new HttpError(400, 'VALIDATION', problems.join('；'));
  return out as PlanLimits;
}
