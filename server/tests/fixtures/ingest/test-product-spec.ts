import { z } from 'zod';
import { parseMoney } from '../../../src/ingest/core/money.js';
import type { ProductDailyRow } from '../../../src/ingest/core/rows.js';
import type { ReportSpec } from '../../../src/ingest/core/types.js';

/** 仅供测试的商品数据报表规格（列名虚构）；拼多多商品数据 ReportSpec 待 M0（003 T049） */
const count = z.string().regex(/^\d+$/, '计数必须是非负整数').transform(Number).pipe(z.number().int().min(0));

export const TEST_PRODUCT_SPEC: ReportSpec<ProductDailyRow> = {
  platform: 'TEST',
  kind: 'PRODUCT',
  ruleVersion: 'test.product@1',
  requiredColumns: [
    { field: 'productId', aliases: ['商品编号'], isId: true },
    { field: 'bizDate', aliases: ['日期'] },
    { field: 'visitors', aliases: ['访客数'] },
    { field: 'orderBuyers', aliases: ['下单人数'] },
    { field: 'paidBuyers', aliases: ['支付人数'] },
    { field: 'paidUnits', aliases: ['支付件数'] },
    { field: 'paidAmount', aliases: ['支付金额'] },
  ],
  optionalColumns: [],
  exportedAt: (preamble) => {
    for (const row of preamble) {
      const m = /导出时间[:：]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(row.join(' '));
      if (m?.[1]) return new Date(`${m[1].replace(' ', 'T')}+08:00`);
    }
    return null;
  },
  rowSchema: z.object({
    productId: z.string().min(1),
    bizDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式不对'),
    visitors: count,
    orderBuyers: count,
    paidBuyers: count,
    paidUnits: count,
    paidAmount: z.string().transform((s, ctx) => {
      try {
        return parseMoney(s).toFixed(4);
      } catch {
        ctx.addIssue({ code: 'custom', message: '金额无法解析' });
        return z.NEVER;
      }
    }),
  }),
  bizDateOf: (r) => r.bizDate,
};

export function productCsv(exported: string, lines: string[]): Buffer {
  return Buffer.from([`导出时间：${exported}`, '商品编号,日期,访客数,下单人数,支付人数,支付件数,支付金额', ...lines].join('\n'), 'utf8');
}
