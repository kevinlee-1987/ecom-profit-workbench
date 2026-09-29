import { describe, expect, it } from 'vitest';
import { rulesFor, RULE_PLATFORMS, scanPii } from '../src/index.js';

const HEADER = ['订单号', '商品标题', '规格', '备注'];
const ID_IDX = new Set([0]);

/** 009 T002：打码形式的买家姓名（淘宝报表中常见），所有平台共用 */
describe('打码姓名', () => {
  it('整格是打码的姓名时命中：张*、欧阳**、李***、王*明', () => {
    for (const name of ['张*', '欧阳**', '李***', '王*明']) {
      const r = scanPii(HEADER, [['1', '收纳盒', '白色', name]], ID_IDX);
      expect({ name, r }).toEqual({ name, r: { hit: true, columns: ['备注'], rules: ['maskedName'] } });
    }
  });

  it('打码手机号仍按原规则命中', () => {
    const r = scanPii(HEADER, [['1', '收纳盒', '白色', '138****5678']], ID_IDX);
    expect(r.hit && r.rules).toEqual(['maskedPhone']);
  });

  it('常见商品名、规格、促销文案中的 * 不误报', () => {
    for (const cell of ['T恤 *2件', '5*10cm', '买一送一**', '**爆款**', '收纳盒*', '宝宝*3', '黑色*', '三件套**限时', '中*大码', '红*蓝', '男*女', '长*宽', '大*']) {
      const r = scanPii(HEADER, [['1', cell, cell, '']], ID_IDX);
      expect({ cell, r }).toEqual({ cell, r: { hit: false } });
    }
  });
});

/** 009 T001：按平台的规则 */
describe('rulesFor', () => {
  it('每个平台各有一套规则和规则版本；未知平台抛错', () => {
    expect(RULE_PLATFORMS).toEqual(['PDD', 'TAOBAO']);
    expect(Object.keys(rulesFor('PDD').COLUMNS)).toEqual(['ORDER', 'BILL_FUND_DETAIL', 'BILL_RECONCILIATION', 'PROMO_FULL_SITE', 'PROMO_SEARCH', 'PROMO_SCENE', 'PRODUCT']);
    // 淘宝的列名等淘宝版 M0
    expect(rulesFor('TAOBAO')).toMatchObject({ COLUMNS: {}, STRIP: {} });
    expect(typeof rulesFor('TAOBAO').RULES_VERSION).toBe('string');
    expect(() => rulesFor('DOUYIN')).toThrow(/DOUYIN/);
  });
});
