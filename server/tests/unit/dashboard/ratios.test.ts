import { describe, expect, it } from 'vitest';
import { margin, orderConv, payConv, ratio, refundRate, sumMoney } from '../../../src/dashboard/ratios.js';
import { D } from '../../../src/shared/decimal.js';

describe('看板比率（006 T007）', () => {
  it('分母为 0 返回 null；结果是 Decimal 字符串', () => {
    expect(ratio('1', '0')).toBeNull();
    expect(ratio('1', '3')).toBe('0.33333333');
    expect(margin('-10', '0.0000')).toBeNull();
  });

  it('多店合计后重新相除，不对各店比率求平均', () => {
    const a = { profit: '100', income: '1000' };
    const b = { profit: '0', income: '10' };
    const combined = margin(sumMoney([a.profit, b.profit]), sumMoney([a.income, b.income]));
    expect(combined).toBe(D(100).div(1010).toFixed(8));
    expect(combined).not.toBe(D(margin(a.profit, a.income) as string).plus(margin(b.profit, b.income) as string).div(2).toFixed(8));
  });

  it('漏斗：访客 1000、下单 60、支付 50、退款 5 单', () => {
    expect(D(orderConv(60, 1000) as string).eq('0.06')).toBe(true);
    expect(D(payConv(50, 1000) as string).eq('0.05')).toBe(true);
    expect(D(refundRate(5, 50) as string).eq('0.1')).toBe(true);
    expect(orderConv(1, 0)).toBeNull();
  });
});
