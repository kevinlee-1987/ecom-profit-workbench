import { afterEach, describe, expect, it } from 'vitest';
import { safeLog } from '../../../src/ingest/core/safe-log.js';
import { setLogSink } from '../../../src/shared/log.js';

let restore: () => void = () => undefined;
afterEach(() => restore());

describe('ingest 日志白名单（003 T053）', () => {
  it('只输出白名单字段；错误只记类名，不记 message', () => {
    const lines: string[] = [];
    restore = setLogSink((l) => lines.push(l));
    const err = new Error('duplicate key value (orderNo)=(13900001111)');
    safeLog('error', 'ingest.process', { batchId: 'b1', rowCount: 3, cell: '13900001111', remark: '到了打' }, err);
    const o = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(o).toMatchObject({ level: 'error', msg: 'ingest.process', batchId: 'b1', rowCount: 3, errorName: 'Error' });
    expect(o).not.toHaveProperty('cell');
    expect(o).not.toHaveProperty('remark');
    expect(lines[0]).not.toContain('13900001111');
  });
});
