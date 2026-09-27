import { z } from 'zod';
import { isKnown } from '../../../src/adapters/pdd/bill-type-map.js';
import { parseMoney } from '../../../src/ingest/core/money.js';
import type { BillRow, PlanType, PromoRow } from '../../../src/ingest/core/rows.js';
import type { ReportSpec } from '../../../src/ingest/core/types.js';

/**
 * 仅供测试的账单与推广报表规格：列名是虚构的，与拼多多真实报表无关。
 * 拼多多的账单、推广 ReportSpec 等 M0 确认列名后再写（003 T044、T045）。
 */
const TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const toDate = (s: string) => new Date(`${s.replace(' ', 'T')}+08:00`);
const shanghaiDate = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const money = z.string().transform((s, ctx) => {
  try {
    return parseMoney(s).toFixed(4);
  } catch {
    ctx.addIssue({ code: 'custom', message: '金额无法解析' });
    return z.NEVER;
  }
});
const exportedAt = (preamble: string[][]) => {
  for (const row of preamble) {
    const m = /导出时间[:：]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/.exec(row.join(' '));
    if (m?.[1]) return toDate(m[1]);
  }
  return null;
};

export const TEST_BILL_SPEC: ReportSpec<BillRow> = {
  platform: 'TEST',
  kind: 'BILL',
  subKind: 'FUND_DETAIL',
  ruleVersion: 'test.bill@1',
  requiredColumns: [
    { field: 'flowNo', aliases: ['流水号'], isId: true },
    { field: 'rawType', aliases: ['账务类型'] },
    { field: 'amount', aliases: ['金额'] },
    { field: 'occurredAt', aliases: ['发生时间'] },
  ],
  optionalColumns: [{ field: 'orderNo', aliases: ['订单编号'], isId: true }],
  exportedAt,
  rowSchema: z
    .object({
      flowNo: z.string().min(1, '流水号不能为空'),
      orderNo: z
        .string()
        .optional()
        .transform((s) => (s ? s : null)),
      rawType: z.string().min(1),
      amount: money,
      occurredAt: z.string().regex(TS, '时间格式不对').transform(toDate),
    })
    .transform(
      (r): BillRow => ({ ...r, rawTypeUnrecognized: !isKnown(r.rawType), bizDate: shanghaiDate(r.occurredAt) }),
    ),
  bizDateOf: (r) => r.bizDate,
};

export function testPromoSpec(planType: PlanType): ReportSpec<PromoRow> {
  return {
    platform: 'TEST',
    kind: 'PROMO',
    subKind: planType,
    ruleVersion: 'test.promo@1',
    requiredColumns: [
      { field: 'planId', aliases: ['计划编号'], isId: true },
      { field: 'planName', aliases: ['计划名称'] },
      { field: 'productId', aliases: ['商品编号'], isId: true },
      { field: 'bizDate', aliases: ['日期'] },
      { field: 'spend', aliases: ['花费'] },
      { field: 'gmv', aliases: ['推广成交额'] },
    ],
    optionalColumns: [],
    exportedAt,
    rowSchema: z
      .object({
        planId: z.string().min(1),
        planName: z.string().min(1),
        productId: z.string().min(1),
        bizDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式不对'),
        spend: money,
        gmv: money,
      })
      .transform((r): PromoRow => ({ ...r, planType })),
    bizDateOf: (r) => r.bizDate,
  };
}

export function billCsv(exported: string, lines: string[]): Buffer {
  return Buffer.from([`导出时间：${exported}`, '流水号,订单编号,账务类型,金额,发生时间', ...lines].join('\n'), 'utf8');
}

export function promoCsv(exported: string, lines: string[]): Buffer {
  return Buffer.from([`导出时间：${exported}`, '计划编号,计划名称,商品编号,日期,花费,推广成交额', ...lines].join('\n'), 'utf8');
}
