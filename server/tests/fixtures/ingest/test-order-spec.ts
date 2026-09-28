import { z } from 'zod';
import { mapOrderStatus, resolveReceivedAt } from '../../../src/adapters/pdd/order-status-map.js';
import { storedRefund } from '../../../src/adapters/pdd/refund-type-map.js';
import { parseMoney } from '../../../src/ingest/core/money.js';
import type { OrderRow } from '../../../src/ingest/core/rows.js';
import type { ReportSpec } from '../../../src/ingest/core/types.js';

/**
 * 仅供测试的订单报表规格：列名是虚构的，与拼多多真实订单报表无关；输出标准的 OrderRow，
 * 状态与退款映射复用 adapters/pdd 的占位映射。拼多多订单报表的 ReportSpec 等 M0 确认列名后再写（003 T033）。
 */
const ts = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '时间格式不对')
  .transform((s) => new Date(`${s.replace(' ', 'T')}+08:00`));
const optTs = z
  .string()
  .optional()
  .transform((s, ctx) => {
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
      ctx.addIssue({ code: 'custom', message: '时间格式不对' });
      return z.NEVER;
    }
    return new Date(`${s.replace(' ', 'T')}+08:00`);
  });
const money = z.string().transform((s, ctx) => {
  try {
    return parseMoney(s).toFixed(4);
  } catch {
    ctx.addIssue({ code: 'custom', message: '金额无法解析' });
    return z.NEVER;
  }
});
const optMoney = z
  .string()
  .optional()
  .transform((s, ctx) => {
    if (!s) return null;
    try {
      return parseMoney(s).toFixed(4);
    } catch {
      ctx.addIssue({ code: 'custom', message: '金额无法解析' });
      return z.NEVER;
    }
  });
const opt = z
  .string()
  .optional()
  .transform((s) => (s ? s : null));
const shanghaiDate = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);

export const TEST_ORDER_SPEC: ReportSpec<OrderRow> = {
  platform: 'PDD',
  kind: 'ORDER',
  ruleVersion: 'test.order-full@1',
  requiredColumns: [
    { field: 'orderNo', aliases: ['订单编号'], isId: true },
    { field: 'orderedAt', aliases: ['下单时间'] },
    { field: 'productId', aliases: ['商品编号'], isId: true },
    { field: 'skuId', aliases: ['规格编号'], isId: true },
    { field: 'quantity', aliases: ['数量'] },
    { field: 'sellerIncome', aliases: ['实收金额'] },
    { field: 'province', aliases: ['省份'] },
    { field: 'rawStatus', aliases: ['订单状态'] },
  ],
  optionalColumns: [
    { field: 'paidAt', aliases: ['支付时间'] },
    { field: 'shippedAt', aliases: ['发货时间'] },
    { field: 'receivedAt', aliases: ['收货时间'] },
    { field: 'merchantCode', aliases: ['商家编码'], isId: true },
    { field: 'productName', aliases: ['商品名称'] },
    { field: 'rawRefundStatus', aliases: ['售后状态'] },
    { field: 'refundAmount', aliases: ['退款金额'] },
    { field: 'refundedAt', aliases: ['退款时间'] },
    { field: 'goodsReturned', aliases: ['是否退货'] },
    // 009：报表规格可以提供子订单号列（淘宝一笔订单多个商品），没有时为空字符串
    { field: 'lineNo', aliases: ['子订单编号'], isId: true },
  ],
  exportedAt: (preamble) => {
    for (const row of preamble) {
      const m = /导出时间[:：]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(row.join(' '));
      if (m?.[1]) return new Date(`${m[1].replace(' ', 'T')}+08:00`);
    }
    return null;
  },
  rowSchema: z
    .object({
      orderNo: z.string().min(1, '订单编号不能为空'),
      lineNo: opt,
      orderedAt: ts,
      paidAt: optTs,
      shippedAt: optTs,
      receivedAt: optTs,
      productId: z.string().min(1),
      skuId: z.string().min(1),
      merchantCode: opt,
      productName: opt,
      quantity: z.string().regex(/^\d+$/, '数量必须是正整数').transform(Number).pipe(z.number().int().min(1, '数量必须 ≥ 1')),
      sellerIncome: money,
      province: z.string().min(1),
      rawStatus: z.string().min(1),
      rawRefundStatus: opt,
      refundAmount: optMoney,
      refundedAt: optTs,
      goodsReturned: z
        .string()
        .optional()
        .transform((s) => (s === '是' ? true : s === '否' ? false : null)),
    })
    .transform((r): OrderRow => {
      const status = mapOrderStatus(r.rawStatus);
      const refund = storedRefund(r.rawRefundStatus);
      const received = resolveReceivedAt(r.receivedAt, status.stage, null);
      return {
        orderNo: r.orderNo,
        lineNo: r.lineNo ?? '',
        orderedAt: r.orderedAt,
        paidAt: r.paidAt,
        shippedAt: r.shippedAt,
        ...received,
        productId: r.productId,
        skuId: r.skuId,
        merchantCode: r.merchantCode,
        categoryId: null,
        productName: r.productName,
        skuSpec: null,
        quantity: r.quantity,
        sellerIncome: r.sellerIncome,
        province: r.province,
        rawStatus: r.rawStatus,
        orderStatusUnrecognized: status.unrecognized,
        rawRefundStatus: r.rawRefundStatus,
        refundType: refund.refundType,
        refundAmount: refund.refundType ? r.refundAmount : null,
        refundedAt: refund.refundType ? r.refundedAt : null,
        goodsReturned: refund.refundType ? r.goodsReturned : null,
        refundStatusUnrecognized: refund.refundStatusUnrecognized,
        bizDate: shanghaiDate(r.orderedAt),
      };
    }),
  bizDateOf: (row) => row.bizDate,
};

export const ORDER_HEADER =
  '订单编号,下单时间,支付时间,发货时间,收货时间,商品编号,规格编号,商家编码,商品名称,数量,实收金额,省份,订单状态,售后状态,退款金额,退款时间,是否退货';

/** 生成订单报表：第一行是导出时间说明行（决定「较新者为准」的比较依据） */
export function orderCsv(exportedAt: string, lines: string[]): Buffer {
  return Buffer.from([`导出时间：${exportedAt}`, ORDER_HEADER, ...lines].join('\n'), 'utf8');
}

/** 一行订单：只需给出变化的列 */
export function orderLine(o: Partial<Record<'no' | 'at' | 'status' | 'refund' | 'amount' | 'refundAmount' | 'shipped' | 'income', string>>): string {
  return [
    o.no ?? 'O1',
    o.at ?? '2026-09-19 10:00:00',
    '2026-09-19 10:01:00',
    o.shipped ?? '',
    '',
    'P1',
    'K1',
    'MC-1',
    '收纳盒',
    '1',
    o.income ?? '39.90',
    '浙江省',
    o.status ?? '待发货',
    o.refund ?? '',
    o.refundAmount ?? '',
    o.refund ? '2026-09-21 10:00:00' : '',
    '',
  ].join(',');
}
