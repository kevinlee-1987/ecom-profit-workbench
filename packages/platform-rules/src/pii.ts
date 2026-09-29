/**
 * 买家个人信息的检测规则（宪章原则 I；003 research R5；002 research R6）。
 * 插件的本地自检和服务端的拒收检查都直接调用这里的 scanPii，任何一方都不重新实现（002 contracts/pdd-rules.md 约束 3；009 起所有平台共用）。
 * 检测结果只包含命中的列名和规则名，不包含命中的原始内容。
 */
import { normalizeHeader } from './normalize.js';

export interface PiiRules {
  bannedHeaders: string[];
  contentPatterns: { name: string; regex: RegExp }[];
}

/** 常见单字姓（百家姓前 100 个左右）：打码姓名的首字只认这些，避免「红*蓝」「男*女」「大*」这类规格被误判（009 代码审查） */
const SURNAMES = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';

export const PII: PiiRules = {
  // 列名包含这些词就视为个人信息列
  bannedHeaders: ['收货人', '收件人', '买家姓名', '手机', '电话', '联系方式', '收货地址', '详细地址'],
  contentPatterns: [
    { name: 'phone', regex: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
    { name: 'maskedPhone', regex: /1[3-9]\d\*{4}\d{4}/ },
    // 打码的姓名（淘宝等平台的报表中常见，009 T002）：整格为「单字姓 + 1–3 个 *」「复姓 + 1–2 个 *」或「姓 * 名」。
    // 单字姓只认常见姓氏、双字只认常见复姓，避免把「黑色*」「红*蓝」这类规格误判成姓名【M0 用真实样本测误报率，009 T037】
    {
      name: 'maskedName',
      regex: new RegExp(`^(?:[${SURNAMES}]\\*{1,3}|(?:欧阳|司马|上官|诸葛|东方|皇甫|尉迟|公孙|慕容|长孙|宇文|司徒|夏侯|轩辕|令狐|钟离|端木|南宫|西门|独孤)\\*{1,2}|[${SURNAMES}]\\*[一-龥])$`),
    },
    // 同时出现「省/市」「区/县」「路/街/号/弄/村」的文本视为详细地址【M0 用真实样本测误报率】
    { name: 'address', regex: /(省|市).*(区|县).*(路|街|号|弄|村)/ },
  ],
};

export type PiiResult = { hit: false } | { hit: true; columns: string[]; rules: string[] };

/**
 * 检查列名和单元格内容。
 * @param header 表头；找不到表头时传空数组（调用方把前若干行都放进 rows 做列名检查）
 * @param idColumnIdx ID 类列（订单号、SKU ID 等）的位置：这些列跳过内容检测，避免长数字被误判为手机号
 */
export function scanPii(
  header: readonly string[],
  rows: Iterable<readonly string[]>,
  idColumnIdx: ReadonlySet<number>,
  rules: PiiRules = PII,
): PiiResult {
  const columns = new Set<string>();
  const hitRules = new Set<string>();
  const colName = (i: number) => {
    const h = header[i];
    return h !== undefined && normalizeHeader(h) !== '' ? normalizeHeader(h) : `第${i + 1}列`;
  };

  header.forEach((h, i) => {
    const n = normalizeHeader(h);
    if (n !== '' && rules.bannedHeaders.some((b) => n.includes(b))) {
      columns.add(colName(i));
      hitRules.add('bannedHeader');
    }
  });

  for (const row of rows) {
    row.forEach((cell, i) => {
      if (idColumnIdx.has(i) || cell === '') return;
      for (const p of rules.contentPatterns) {
        if (p.regex.test(cell)) {
          columns.add(colName(i));
          hitRules.add(p.name);
        }
      }
    });
  }

  return columns.size === 0 ? { hit: false } : { hit: true, columns: [...columns].sort(), rules: [...hitRules].sort() };
}

/** 合并多次（按块）检测的结果 */
export function mergePii(a: PiiResult, b: PiiResult): PiiResult {
  if (!a.hit) return b;
  if (!b.hit) return a;
  return {
    hit: true,
    columns: [...new Set([...a.columns, ...b.columns])].sort(),
    rules: [...new Set([...a.rules, ...b.rules])].sort(),
  };
}
