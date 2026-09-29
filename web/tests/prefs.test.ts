import { describe, expect, it } from 'vitest';
import { mergePrefs, readPrefs } from '../lib/dashboard/prefs.js';

describe('看板偏好 Cookie（006 T019）', () => {
  it('按租户分键：写一个租户不影响另一个；只保留合法字段；解析失败当作没有偏好', () => {
    const a = mergePrefs(null, 'tA', { stores: ['s1'], preset: 'last30', granularity: 'week', basis: 'SETTLEMENT_DATE', window: 14 });
    const both = mergePrefs(a, 'tB', { stores: 'all' });
    expect(readPrefs(both, 'tA')).toEqual({ stores: ['s1'], preset: 'last30', granularity: 'week', basis: 'SETTLEMENT_DATE', window: 14 });
    expect(readPrefs(both, 'tB')).toEqual({ stores: 'all' });
    expect(readPrefs(both, 'tC')).toEqual({});
    const dirty = encodeURIComponent(JSON.stringify({ tA: { stores: [1, 2], preset: 'custom', window: 5, granularity: 'year', extra: 'x' } }));
    expect(readPrefs(dirty, 'tA')).toEqual({});
    expect(readPrefs('%E0%A4%A', 'tA')).toEqual({});
    expect(readPrefs('not-json', 'tA')).toEqual({});
  });

  it('009：记住平台选择；格式不对的平台丢弃', () => {
    expect(readPrefs(mergePrefs(null, 'tA', { stores: 'all', platform: 'TAOBAO' }), 'tA')).toEqual({ stores: 'all', platform: 'TAOBAO' });
    const dirty = encodeURIComponent(JSON.stringify({ tA: { platform: 'taobao<script>' } }));
    expect(readPrefs(dirty, 'tA')).toEqual({});
  });
});
