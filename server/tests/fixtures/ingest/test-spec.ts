import { z } from 'zod';
import { parseMoney } from '../../../src/ingest/core/money.js';
import type { ReportSpec } from '../../../src/ingest/core/types.js';

/**
 * 仅供测试的 ReportSpec（003 T028）：列名是虚构的，与拼多多真实报表无关。
 * 拼多多各类报表的 ReportSpec 要等 M0 拿到真实报表后再写（宪章 2.0.0 原则 VI）。
 */
export interface TestRow {
  orderNo: string;
  productId: string;
  amount: string;
  quantity: number;
  orderedAt: Date;
  remark: string | null;
}

const required = (name: string) => z.string().min(1, `${name}不能为空`);

const money = z.string().transform((s, ctx) => {
  try {
    return parseMoney(s).toFixed(4);
  } catch {
    ctx.addIssue({ code: 'custom', message: '金额无法解析' });
    return z.NEVER;
  }
});

export const TEST_SPEC: ReportSpec<TestRow> = {
  platform: 'TEST',
  kind: 'ORDER',
  ruleVersion: 'test.order@1',
  requiredColumns: [
    { field: 'orderNo', aliases: ['订单编号', '订单号'], isId: true },
    { field: 'productId', aliases: ['商品编号'], isId: true },
    { field: 'amount', aliases: ['金额(元)'] },
    { field: 'quantity', aliases: ['数量'] },
    { field: 'orderedAt', aliases: ['下单时间'] },
  ],
  optionalColumns: [
    { field: 'remark', aliases: ['备注'] },
    { field: 'storeCode', aliases: ['店铺编号'], isId: true },
  ],
  storeIdColumn: 'storeCode',
  exportedAt: (preamble) => {
    for (const row of preamble) {
      const m = /导出时间[:：]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(row.join(' '));
      if (m?.[1]) return new Date(`${m[1].replace(' ', 'T')}+08:00`);
    }
    return null;
  },
  rowSchema: z
    .object({
      orderNo: required('订单编号'),
      productId: required('商品编号'),
      amount: money,
      quantity: z
        .string()
        .regex(/^\d+$/, '数量必须是正整数')
        .transform(Number)
        .pipe(z.number().int().min(1, '数量必须 ≥ 1')),
      orderedAt: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '下单时间格式不对')
        .transform((s) => new Date(`${s.replace(' ', 'T')}+08:00`)),
      remark: z
        .string()
        .optional()
        .transform((s) => (s ? s : null)),
      storeCode: z.string().optional(),
    })
    .transform(({ orderNo, productId, amount, quantity, orderedAt, remark }) => ({
      orderNo,
      productId,
      amount,
      quantity,
      orderedAt,
      remark,
    })),
  bizDateOf: (row) => new Date(row.orderedAt.getTime() + 8 * 3600_000).toISOString().slice(0, 10),
};
