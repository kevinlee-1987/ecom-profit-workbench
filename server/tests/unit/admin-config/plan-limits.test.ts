import { describe, expect, it } from 'vitest';
import { validatePlanLimits } from '../../../src/admin-config/plan-limits.js';

/** 008 T019：套餐额度的范围与「不限」规则（data-model 第 3 节、spec FR-015） */
const ok = { maxStores: 5, visibleDays: 90, aiDiagnosisPerMonth: 10, autoDiagnosisPerWeek: 1, rebuildPerMonth: null, uploadsPerHourPerStore: 60 };
const err = (patch: Record<string, unknown>) => {
  try {
    validatePlanLimits({ ...ok, ...patch });
    return null;
  } catch (e) {
    return e as { status: number; code: string; message: string };
  }
};

describe('validatePlanLimits', () => {
  it('合法值原样返回；可以为「不限」的项接受 null', () => {
    expect(validatePlanLimits(ok)).toEqual(ok);
    expect(validatePlanLimits({ ...ok, maxStores: null, visibleDays: null, aiDiagnosisPerMonth: null, rebuildPerMonth: null })).toMatchObject({ maxStores: null, visibleDays: null });
    expect(validatePlanLimits({ ...ok, visibleDays: 1, aiDiagnosisPerMonth: 0, autoDiagnosisPerWeek: 0, rebuildPerMonth: 0, uploadsPerHourPerStore: 1, maxStores: 1 })).toMatchObject({ visibleDays: 1, maxStores: 1 });
    expect(validatePlanLimits({ ...ok, visibleDays: 400 }).visibleDays).toBe(400);
  });

  it('越界、小数、负数、字符串、缺项都拒绝，错误信息指明字段中文名', () => {
    expect(err({ maxStores: 0 })).toMatchObject({ status: 400, code: 'VALIDATION', message: expect.stringContaining('店铺数上限') });
    expect(err({ visibleDays: 401 })?.message).toContain('可查看天数');
    expect(err({ visibleDays: 0 })?.message).toContain('可查看天数');
    expect(err({ aiDiagnosisPerMonth: 1.5 })?.message).toContain('每月手动体检次数');
    expect(err({ rebuildPerMonth: -1 })?.message).toContain('每月全量重算次数');
    expect(err({ uploadsPerHourPerStore: 0 })?.message).toContain('每店每小时上传次数');
    expect(err({ maxStores: '5' })?.message).toContain('店铺数上限');
    const missing = { ...ok } as Record<string, unknown>;
    delete missing.visibleDays;
    expect(() => validatePlanLimits(missing)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
  });

  it('每周自动体检次数和每店每小时上传次数不能为「不限」', () => {
    expect(err({ autoDiagnosisPerWeek: null })?.message).toContain('每周自动体检次数');
    expect(err({ uploadsPerHourPerStore: null })?.message).toContain('每店每小时上传次数');
  });
});
