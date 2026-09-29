import { D, largestRemainder, type Dec } from '../../shared/decimal.js';
import type { BillFlowInput } from './schemas.js';

/**
 * 这一行在整笔订单中的位置（009 代码审查）：按单收取的费用（面单、每单固定的平台费）按各行成交收入比例分到行，
 * 不能每行都收一整份。只有一行的订单不需要。
 */
export interface LineShare {
  /** 各行的分摊权重（成交收入） */
  weights: readonly Dec[];
  /** 这一行在 weights 中的位置 */
  index: number;
}

/** 按单收取的金额分给这一行：最大余数法，各行之和严格等于原金额；没有 LineShare 时原样返回 */
export function shareOfOrder(amount: Dec, line: LineShare | undefined): Dec {
  if (!line || line.weights.length <= 1) return amount;
  const positive = line.weights.map((w) => D.max(w, 0));
  const weights = positive.some((w) => !w.isZero()) ? positive : line.weights.map(() => new D(1));
  const { parts, unallocated } = largestRemainder(amount.abs(), weights);
  const part = (parts[line.index] ?? new D(0)).plus(line.index === 0 ? unallocated : 0);
  return amount.isNegative() ? part.negated() : part;
}

/** 一笔订单的一行（子订单）：利润按行计算，id 为订单记录的 id */
export interface OrderLine {
  id: string;
  /** 子订单号；拼多多一笔订单只有一行，为空字符串 */
  lineNo: string;
  /** 这一行的成交收入，作为分摊权重 */
  income: Dec;
}

/**
 * 把一笔订单的账单流水分到各行（009 research R5）：
 * - 流水带子订单号、并且能对上某一行时，直接给这一行，不分摊
 * - 其余流水：只有一行时原样给这一行（拼多多，结果与改动前完全一致）；
 *   有多行时，每条流水按各行的成交收入比例分摊（最大余数法，最小单位 0.0001，与推广费分摊相同），
 *   负数按绝对值分摊后再取负；各行收入都不大于 0 时按行数平分。分摊后的流水保留原流水号，金额为这一行的份额。
 * 每条流水分到各行的金额之和严格等于原金额（平台结算净额不变）。
 */
export function allocateFlowsToLines(lines: readonly OrderLine[], flows: readonly BillFlowInput[]): Map<string, BillFlowInput[]> {
  const out = new Map<string, BillFlowInput[]>(lines.map((l) => [l.id, []]));
  const first = lines[0];
  if (!first) return out;
  const byLineNo = new Map(lines.map((l) => [l.lineNo, l.id]));

  const rest: BillFlowInput[] = [];
  for (const f of flows) {
    const direct = f.lineNo ? byLineNo.get(f.lineNo) : undefined;
    if (direct) out.get(direct)?.push(f);
    else rest.push(f);
  }
  if (lines.length === 1) {
    out.get(first.id)?.push(...rest);
    return out;
  }

  const positive = lines.map((l) => D.max(l.income, 0));
  const weights = positive.some((w) => !w.isZero()) ? positive : lines.map(() => new D(1));
  for (const f of rest) {
    const { parts, unallocated } = largestRemainder(f.amount.abs(), weights);
    // 流水金额最多 4 位小数，不会有零头；万一有，并到第一行，保证总额不变
    const sign = f.amount.isNegative() ? -1 : 1;
    lines.forEach((l, i) => {
      const part = (parts[i] ?? new D(0)).plus(i === 0 ? unallocated : 0).times(sign);
      out.get(l.id)?.push({ ...f, amount: part });
    });
  }
  return out;
}
