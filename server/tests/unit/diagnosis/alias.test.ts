import { describe, expect, it } from 'vitest';
import { AliasError, buildAliasMap, letters, restore, scanForLeaks, toAliased } from '../../../src/diagnosis/alias.js';
import { runChecks } from '../../../src/diagnosis/checks/index.js';
import { input, problemInput, store } from '../../fixtures/diagnosis/check-input.js';

describe('名称代号化（007 T009）', () => {
  it('代号：店铺1…、商品A…Z、AA…、计划1…；同一对象在一次体检中代号唯一且稳定', () => {
    expect([0, 25, 26, 27, 51, 52].map(letters)).toEqual(['A', 'Z', 'AA', 'AB', 'AZ', 'BA']);
    const products = Array.from({ length: 3 }, (_, i) => ({ productId: `P${i}`, name: `亏损商品${i}`, income: '100', combinedProfit: '-50' }));
    const fs = runChecks(input([store({ products })]));
    const map = buildAliasMap(fs, [{ id: 's1', name: '旗舰店' }]);
    expect(map.stores).toEqual({ 店铺1: { storeId: 's1', name: '旗舰店' } });
    expect(Object.entries(map.products).map(([a, v]) => [a, v.id])).toEqual([
      ['商品A', 'P0'],
      ['商品B', 'P1'],
      ['商品C', 'P2'],
    ]);
    expect(buildAliasMap(fs, [{ id: 's1', name: '旗舰店' }])).toEqual(map);
  });

  it('发给模型的内容没有真实名称、商品 ID；label 用代号；OK 与数据不足的项不发送', () => {
    const fs = runChecks(problemInput());
    const map = buildAliasMap(fs, [{ id: 's1', name: '旗舰店' }]);
    const payload = JSON.stringify(toAliased(fs, map));
    expect(scanForLeaks(payload, map)).toEqual([]);
    for (const secret of ['旗舰店', '搜索-保温杯主推', '场景-雨伞', 'PL1', 'PL2']) expect(payload).not.toContain(secret);
    expect(payload).toContain('计划1 估算亏损');
    expect(toAliased(fs, map).every((f) => f.severity !== 'OK' && f.severity !== 'INSUFFICIENT_DATA')).toBe(true);
  });

  it('scanForLeaks 发现真实名称；restore 把代号换回名称，遇到代号表之外的代号报错', () => {
    const fs = runChecks(problemInput());
    const map = buildAliasMap(fs, [{ id: 's1', name: '旗舰店' }]);
    expect(scanForLeaks('请检查搜索-保温杯主推的出价', map)).toEqual(['搜索-保温杯主推']);
    expect(restore('店铺1 的计划1、计划2 在亏钱', map)).toBe('旗舰店 的搜索-保温杯主推、场景-雨伞 在亏钱');
    expect(() => restore('计划9 在亏钱', map)).toThrow(AliasError);
  });
});
