import { describe, expect, it, vi } from 'vitest';
import { log, pick } from '../../src/core/log';

/** 002 T004：日志只输出白名单字段 */
describe('log', () => {
  it('白名单以外的字段一律丢弃；字符串截断', () => {
    expect(pick({ event: 'x', storeId: 's1', rowCount: 3, phone: '13912345678', row: ['张三'], token: 'secret', code: 'a'.repeat(500) })).toEqual({
      event: 'x',
      storeId: 's1',
      rowCount: 3,
      code: 'a'.repeat(120),
    });
  });

  it('输出的内容中没有报表内容和令牌', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    log('warn', { event: 'strip.failed', kind: 'ORDER', ...({ cell: '13912345678', deviceToken: 'tok' } as object) });
    const out = JSON.stringify(spy.mock.calls);
    expect(out).toContain('strip.failed');
    expect(out).not.toMatch(/13912345678|tok"/);
    spy.mockRestore();
  });
});
