import { describe, expect, it } from 'vitest';
import { assertBatchTransition, InvalidBatchTransitionError } from '../../../src/ingest/core/batch-status.js';
import { sellerMessage } from '../../../src/ingest/services/seller-message.js';

const base = { kind: 'ORDER' as const, okCount: 1284, errorCount: 6 };

describe('卖家提示文案（003 contracts/http-api.md，SC-007）', () => {
  it('成功与部分成功带报表名和条数', () => {
    expect(sellerMessage({ ...base, status: 'SUCCEEDED' })).toBe('订单报表同步成功 1,284 条');
    expect(sellerMessage({ ...base, status: 'PARTIAL' })).toBe('订单报表同步成功 1,284 条，6 条数据异常已跳过');
  });

  it('各失败码对应的文案', () => {
    expect(sellerMessage({ ...base, status: 'REJECTED_PII', failure: { code: 'PII_DETECTED' } })).toBe('上传包含买家个人信息，已拒收，请更新插件');
    expect(sellerMessage({ ...base, status: 'REJECTED_STORE_MISMATCH' })).toBe('报表不属于当前店铺，已拒收');
    expect(sellerMessage({ ...base, status: 'FORMAT_MISMATCH', failure: { code: 'MISSING_COLUMNS' } })).toBe('订单报表格式已变化，正在适配，请稍后');
    expect(sellerMessage({ ...base, kind: 'BILL', subKind: 'RECONCILIATION', status: 'FORMAT_MISMATCH', failure: { code: 'ROW_ERROR_RATE' } })).toBe(
      '对账单异常数据过多，已暂停入库，我们会尽快处理',
    );
    expect(sellerMessage({ ...base, status: 'UNREADABLE' })).toBe('文件无法读取，请重新同步');
    expect(sellerMessage({ ...base, status: 'FAILED' })).toBe('处理失败，系统会自动重试');
  });
});

describe('批次状态机（003 data-model §1）', () => {
  it('合法迁移', () => {
    expect(() => assertBatchTransition('RECEIVED', 'SCANNING')).not.toThrow();
    expect(() => assertBatchTransition('SCANNING', 'REJECTED_PII')).not.toThrow();
    expect(() => assertBatchTransition('PARSING', 'PARTIAL')).not.toThrow();
    expect(() => assertBatchTransition('PARSING', 'SCANNING')).not.toThrow();
  });

  it('非法迁移抛错', () => {
    expect(() => assertBatchTransition('RECEIVED', 'SUCCEEDED')).toThrow(InvalidBatchTransitionError);
    expect(() => assertBatchTransition('SUCCEEDED', 'SCANNING')).toThrow(InvalidBatchTransitionError);
    expect(() => assertBatchTransition('SCANNING', 'SUCCEEDED')).toThrow(InvalidBatchTransitionError);
    expect(() => assertBatchTransition('REJECTED_PII', 'PARSING')).toThrow(InvalidBatchTransitionError);
  });
});
