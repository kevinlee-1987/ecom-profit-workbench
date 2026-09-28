import { describe, expect, it } from 'vitest';
import { filterToParams, parseFilter, presetRange } from '../../../src/dashboard/filter.js';

const ctx = { view: 'overview' as const, visibleFrom: null, visibleDays: null };

describe('看板筛选条件（006 T005）', () => {
  it('预设按北京时间推出日期：UTC 16:00 前后分属两天', () => {
    const before = new Date('2026-09-27T15:59:00Z'); // 北京时间 23:59
    const after = new Date('2026-09-27T16:00:00Z'); // 北京时间次日 00:00
    expect(presetRange('today', before)).toEqual({ from: '2026-09-27', to: '2026-09-27' });
    expect(presetRange('today', after)).toEqual({ from: '2026-09-28', to: '2026-09-28' });
    expect(presetRange('yesterday', after)).toEqual({ from: '2026-09-27', to: '2026-09-27' });
    expect(presetRange('last7', before)).toEqual({ from: '2026-09-21', to: '2026-09-27' });
    expect(presetRange('last30', before)).toEqual({ from: '2026-08-29', to: '2026-09-27' });
    expect(presetRange('thisMonth', before)).toEqual({ from: '2026-09-01', to: '2026-09-27' });
    expect(presetRange('lastMonth', before)).toEqual({ from: '2026-08-01', to: '2026-08-31' });
    expect(presetRange('lastMonth', new Date('2026-03-10T04:00:00Z'))).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('默认：全部店铺、近 7 天、按日、按下单日、统计期 7 天', () => {
    const r = parseFilter({}, { ...ctx, now: new Date('2026-09-27T04:00:00Z') });
    expect(r).toEqual({
      filter: { stores: 'all', platform: 'ALL', preset: 'last7', from: '2026-09-21', to: '2026-09-27', granularity: 'day', basis: 'ORDER_DATE', window: 7, sort: 'bucket', order: 'asc', page: 1, pageSize: 50, q: null },
      clampedFrom: false,
      errors: [],
    });
  });

  it('from 早于 visibleFrom 时截取并标记；visibleFrom 为 null 时不截取', () => {
    const p = { from: '2026-09-01', to: '2026-09-27' };
    expect(parseFilter(p, { ...ctx, visibleFrom: '2026-09-21', visibleDays: 7 })).toMatchObject({ filter: { preset: 'custom', from: '2026-09-21', to: '2026-09-27' }, clampedFrom: true, errors: [] });
    expect(parseFilter(p, ctx)).toMatchObject({ filter: { from: '2026-09-01' }, clampedFrom: false });
  });

  it('统计期必须 ≤ 可查看天数：免费版传 14 回退为 7 并报错；不限时 30 可用', () => {
    const free = parseFilter({ window: '14' }, { ...ctx, view: 'breakeven', visibleFrom: '2026-09-21', visibleDays: 7 });
    expect(free.filter.window).toBe(7);
    expect(free.errors).toHaveLength(1);
    expect(parseFilter({ window: '30' }, { ...ctx, view: 'breakeven' })).toMatchObject({ filter: { window: 30 }, errors: [] });
    expect(parseFilter({ window: '5' }, ctx).errors).toHaveLength(1);
  });

  it('日期范围：from ≤ to、最长 366 天；sort 只接受白名单；pageSize ≤ 200', () => {
    const now = new Date('2026-09-27T04:00:00Z');
    expect(parseFilter({ from: '2026-09-10', to: '2026-09-01' }, { ...ctx, now })).toMatchObject({ filter: { preset: 'last7', from: '2026-09-21' } });
    expect(parseFilter({ from: '2025-01-01', to: '2026-09-01' }, ctx).errors).toHaveLength(1);
    expect(parseFilter({ from: '2025-09-01', to: '2026-08-31' }, ctx).errors).toEqual([]);
    expect(parseFilter({ from: '2026-02-30', to: '2026-03-01' }, ctx).errors).toHaveLength(1);
    const p = parseFilter({ sort: 'hack', pageSize: '500' }, { ...ctx, view: 'products' });
    expect(p.filter).toMatchObject({ sort: 'combinedProfit', order: 'desc', pageSize: 50 });
    expect(p.errors).toHaveLength(2);
    expect(parseFilter({ sort: 'margin', order: 'asc' }, { ...ctx, view: 'products' }).filter).toMatchObject({ sort: 'margin', order: 'asc' });
  });

  it('stores：all 与显式列表；缺少参数时用上次选择补全', () => {
    expect(parseFilter({ stores: 'a,b,a' }, ctx).filter.stores).toEqual(['a', 'b']);
    expect(parseFilter({ stores: 'all' }, ctx).filter.stores).toBe('all');
    const prefs = { stores: ['s1'], preset: 'last30' as const, granularity: 'week' as const, basis: 'SETTLEMENT_DATE' as const, window: 14 as const };
    const r = parseFilter({}, { ...ctx, view: 'breakeven', prefs, now: new Date('2026-09-27T04:00:00Z') });
    expect(r.filter).toMatchObject({ stores: ['s1'], preset: 'last30', from: '2026-08-29', granularity: 'week', basis: 'SETTLEMENT_DATE', window: 14 });
    // 上次选择的统计期超过当前套餐时回退
    expect(parseFilter({}, { ...ctx, view: 'breakeven', prefs, visibleDays: 7, visibleFrom: '2026-09-21' }).filter.window).toBe(7);
  });

  it('filterToParams 与 parseFilter 互逆', () => {
    const f = parseFilter({ stores: 's1,s2', from: '2026-09-01', to: '2026-09-10', granularity: 'week', basis: 'SETTLEMENT_DATE', window: '14' }, { ...ctx, view: 'breakeven' }).filter;
    expect(parseFilter(filterToParams(f), { ...ctx, view: 'breakeven' }).filter).toEqual(f);
  });
});
