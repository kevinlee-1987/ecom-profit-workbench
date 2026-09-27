import { D, type Dec } from '../../shared/decimal.js';

const FULL_WIDTH: Readonly<Record<string, string>> = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4', '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '．': '.', '，': ',', '－': '-', '（': '(', '）': ')', '＋': '+',
};

/**
 * 解析报表中的金额（003 data-model §3，FR-010）：去掉千分位、「元」和货币符号，
 * `(12.30)` 视为 `-12.30`，全角数字转成半角；结果用 Decimal 精确表示。
 * 无法精确解析时抛错，不会返回 0。
 */
export function parseMoney(raw: string): Dec {
  let s = [...raw].map((ch) => FULL_WIDTH[ch] ?? ch).join('').trim();
  s = s.replace(/[元¥￥\s]/g, '').replace(/,/g, '');
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1] ?? '';
  }
  if (s.startsWith('+')) s = s.slice(1);
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`无法解析的金额：${raw.slice(0, 50)}`);
  const d = new D(s);
  return negative ? d.negated() : d;
}
