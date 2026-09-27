import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDD_FEE_DEFAULTS, PDD_REFUNDABLE_FEE_KINDS } from '../../src/adapters/pdd/fee-defaults.js';
import { computeOrder } from '../../src/profit/core/compute-order.js';
import { parseBillFlow, parseCostRecord, parseFeeRule, parseOrder, parseSellerFeeRow } from '../../src/profit/core/schemas.js';
import { D, money, sum } from '../../src/shared/decimal.js';

/**
 * M0 金样本测试（宪章原则 III，SC-001）。
 * 样本目录 m0-validation/samples/<卖家>/ 不进 git，格式见 server/src/profit/README.md：
 * - inputs.json：{ orders, costs, feeRules, sellerFee, promoShares: {orderNo: 金额}, refundStats: {productId: {...}}, billFlows? }
 * - expected.json：{ orders: {orderNo: 卖家认可的预估利润}, monthTotal: 店铺月合计, settlementNet?: {orderNo: 平台账单净额} }
 * 没有样本时跳过。
 */

interface SampleInputs {
  orders: unknown[];
  costs: unknown[];
  feeRules?: unknown[];
  sellerFee: unknown[];
  promoShares?: Record<string, string | null>;
  refundStats: Record<string, { productRate: string | null; productSample: number; storeRate: string }>;
  /** 已映射好 feeKind 的账单流水（SC-002） */
  billFlows?: unknown[];
}
interface SampleExpected {
  orders: Record<string, string>;
  monthTotal: string;
  /** 平台账单上每笔订单的结算净额（SC-002） */
  settlementNet?: Record<string, string>;
}

const SAMPLES_DIR = resolve(import.meta.dirname, '../../../m0-validation/samples');
const samples = existsSync(SAMPLES_DIR)
  ? readdirSync(SAMPLES_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(SAMPLES_DIR, d.name, 'expected.json')))
      .map((d) => d.name)
  : [];

describe('M0 金样本（SC-001）', () => {
  if (samples.length === 0) {
    it('没有 M0 样本，跳过', () => {
      console.log('SKIPPED: no M0 samples');
      expect(samples).toHaveLength(0);
    });
    return;
  }

  for (const name of samples) {
    it(`${name}：店铺月合计差异 ≤ 1%，逐单差异 ≤ 0.01 元的订单占比 ≥ 99%`, () => {
      const dir = join(SAMPLES_DIR, name);
      const inputs = JSON.parse(readFileSync(join(dir, 'inputs.json'), 'utf8')) as SampleInputs;
      const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as SampleExpected;

      const costs = inputs.costs.map(parseCostRecord);
      const feeRules = [...PDD_FEE_DEFAULTS, ...(inputs.feeRules ?? []).map(parseFeeRule)];
      const sellerFee = { rows: inputs.sellerFee.map(parseSellerFeeRow) };
      const flows = (inputs.billFlows ?? []).map(parseBillFlow);

      const results = inputs.orders.map(parseOrder).map((order) => {
        const st = inputs.refundStats[order.productId];
        const share = inputs.promoShares?.[order.orderNo];
        const r = computeOrder({
          order,
          costs,
          feeRules,
          sellerFee,
          refundStats: {
            productRate: st?.productRate ? new D(st.productRate) : null,
            productSample: st?.productSample ?? 0,
            storeRate: new D(st?.storeRate ?? '0'),
          },
          refundableFeeKinds: PDD_REFUNDABLE_FEE_KINDS,
          promoShare: share === undefined || share === null ? null : money(share),
          billFlows: flows.filter((f) => f.orderNo === order.orderNo),
        });
        return { orderNo: order.orderNo, costMissing: r.costMissing, profit: r.estimatedProfit, net: r.platformSettlementNet };
      });

      const counted = results.filter((r) => !r.costMissing);
      const total = sum(counted.map((r) => r.profit));
      const expectedTotal = money(expected.monthTotal);
      const totalDiff = total.minus(expectedTotal).abs();
      expect(totalDiff.lte(expectedTotal.abs().times('0.01'))).toBe(true);

      const compared = counted.filter((r) => expected.orders[r.orderNo] !== undefined);
      const within = compared.filter((r) => r.profit.minus(money(expected.orders[r.orderNo] as string)).abs().lte('0.01'));
      expect(compared.length).toBeGreaterThan(0);
      expect(new D(within.length).div(compared.length).gte('0.99')).toBe(true);

      // SC-002：已结算订单的平台结算净额与平台账单逐单一致（精确到分），一致率 100%
      for (const [orderNo, net] of Object.entries(expected.settlementNet ?? {})) {
        const r = results.find((x) => x.orderNo === orderNo);
        expect(r?.net?.toFixed(2), `订单 ${orderNo} 的平台结算净额`).toBe(money(net).toFixed(2));
      }
    });
  }
});
