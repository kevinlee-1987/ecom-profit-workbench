import { describe, expect, it } from 'vitest';
import { decide } from '../../../src/ingest/core/decide.js';
import { detectHeader } from '../../../src/ingest/core/header.js';
import { sellerMessage } from '../../../src/ingest/services/seller-message.js';
import { TEST_SPEC } from '../../fixtures/ingest/test-spec.js';

describe('报表格式变化的判定（003 T038，US2）', () => {
  it('缺列时 missing 列表正确，未知列被记录', () => {
    const r = detectHeader([['订单编号', '商品编号', '数量', '下单时间', '新增列X', '新增列Y']], TEST_SPEC);
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.missing).toEqual(['amount']);
    expect(r.unknown).toEqual(['新增列X', '新增列Y']);
  });

  it('错误行占 0.5% → PARTIAL；占 2% → FORMAT_MISMATCH；恰好 1% → PARTIAL', () => {
    expect(decide(1000, 5)).toBe('PARTIAL');
    expect(decide(1000, 20)).toBe('FORMAT_MISMATCH');
    expect(decide(1000, 10)).toBe('PARTIAL');
    expect(decide(1000, 0)).toBe('SUCCEEDED');
  });

  it('卖家提示文案带报表中文名', () => {
    const f = (kind: 'ORDER' | 'BILL' | 'PROMO' | 'PRODUCT', subKind: string | null, code: 'MISSING_COLUMNS' | 'ROW_ERROR_RATE') =>
      sellerMessage({ kind, subKind, status: 'FORMAT_MISMATCH', okCount: 0, errorCount: 0, failure: { code } });
    expect(f('ORDER', null, 'MISSING_COLUMNS')).toContain('订单报表');
    expect(f('BILL', 'RECONCILIATION', 'ROW_ERROR_RATE')).toContain('对账单');
    expect(f('PRODUCT', null, 'MISSING_COLUMNS')).toMatch(/^商品/);
  });
});
