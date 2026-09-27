import { describe, expect, it } from 'vitest';
import { scanPiiStream } from '../../../src/ingest/core/pii.js';

async function* rows(list: string[][]): AsyncGenerator<string[]> {
  for (const r of list) yield r;
}

describe('scanPiiStream', () => {
  const header = ['订单编号', '商品编号', '备注'];
  const idIdx = new Set([0, 1]);

  it('跨越多个块时也能发现手机号', async () => {
    const list = Array.from({ length: 2500 }, (_, i) => [`A${i}`, `P${i}`, '']);
    list[2400] = ['A2400', 'P1', '电话 13812345678'];
    const r = await scanPiiStream(rows(list), header, idIdx);
    expect(r).toEqual({ hit: true, columns: ['备注'], rules: ['phone'] });
  });

  it('ID 列中的长数字不误报', async () => {
    const r = await scanPiiStream(rows([['13812345678', '15912345678', '']]), header, idIdx);
    expect(r).toEqual({ hit: false });
  });

  it('找不到表头时，前 20 行都参与列名黑名单检查', async () => {
    const r = await scanPiiStream(rows([['x']]), [], new Set(), [['说明'], ['订单号', '收货人']]);
    expect(r).toEqual({ hit: true, columns: ['收货人'], rules: ['bannedHeader'] });
  });
});
