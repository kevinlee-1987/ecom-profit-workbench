import { describe, expect, it } from 'vitest';
import { extractProvince, mergePii, PROVINCE_NAMES, scanPii } from '../src/index.js';

const HEADER = ['订单号', 'SKU ID', '商品标题', '备注'];
const ID_IDX = new Set([0, 1]);

describe('scanPii（003 不变量 2）', () => {
  it('列名命中黑名单：收货人、手机号、详细地址列', () => {
    const r = scanPii(['订单号', '收货人', '手机号', '详细地址', '金额'], [], new Set([0]));
    expect(r).toEqual({ hit: true, columns: ['手机号', '收货人', '详细地址'], rules: ['bannedHeader'] });
  });

  it('备注中的手机号必定命中', () => {
    const r = scanPii(HEADER, [['240926-001', '1001', '收纳盒', '到了打13812345678']], ID_IDX);
    expect(r).toEqual({ hit: true, columns: ['备注'], rules: ['phone'] });
  });

  it('脱敏手机号也命中', () => {
    const r = scanPii(HEADER, [['240926-001', '1001', '收纳盒', '联系人 138****5678']], ID_IDX);
    expect(r.hit && r.rules).toEqual(['maskedPhone']);
  });

  it('详细地址命中', () => {
    const r = scanPii(HEADER, [['1', '2', '收纳盒', '浙江省金华市婺城区工人路 18 号']], ID_IDX);
    expect(r.hit && r.rules).toContain('address');
  });

  it('【M0 确认】县级市地址（没有区、县字样）目前不命中地址规则，是否放宽规则要用真实样本测误报率后决定', () => {
    const r = scanPii(HEADER, [['1', '2', '收纳盒', '浙江省金华市义乌市稠城街道工人路 18 号']], ID_IDX);
    expect(r).toEqual({ hit: false });
  });

  it('订单号、SKU ID 中形似手机号的长数字不误报', () => {
    const r = scanPii(HEADER, [['13812345678', '15912345678', '收纳盒 3 件套', '']], ID_IDX);
    expect(r).toEqual({ hit: false });
  });

  it('不在 ID 列时，11 位以 1 开头的数字会命中（宁可误报）', () => {
    const r = scanPii(HEADER, [['A1', 'B1', '型号13812345678', '']], ID_IDX);
    expect(r.hit).toBe(true);
  });

  it('更长的数字串中间的 11 位不算手机号', () => {
    const r = scanPii(HEADER, [['A1', 'B1', '条码 6913812345678', '']], ID_IDX);
    expect(r).toEqual({ hit: false });
  });

  it('找不到表头时用列序号作为列名', () => {
    const r = scanPii([], [['13812345678']], new Set());
    expect(r).toEqual({ hit: true, columns: ['第1列'], rules: ['phone'] });
  });

  it('结果中只有列名和规则名，没有命中的原文', () => {
    const r = scanPii(HEADER, [['1', '2', '3', '13812345678']], ID_IDX);
    expect(JSON.stringify(r)).not.toContain('13812345678');
  });

  it('按块检测的结果可以合并', () => {
    const a = scanPii(HEADER, [['1', '2', '3', '13812345678']], ID_IDX);
    const b = scanPii(HEADER, [['1', '2', '上海市浦东新区世纪大道 100 号', '']], ID_IDX);
    expect(mergePii(a, b)).toEqual({ hit: true, columns: ['商品标题', '备注'], rules: ['address', 'phone'] });
    expect(mergePii({ hit: false }, { hit: false })).toEqual({ hit: false });
  });
});

describe('extractProvince（002 约束 2）', () => {
  it('34 个省级行政区都能识别（全称）', () => {
    expect(PROVINCE_NAMES).toHaveLength(34);
    for (const name of PROVINCE_NAMES) expect(extractProvince(`${name}某某路 1 号`)).toBe(name);
  });

  it('简称、直辖市、自治区都能识别', () => {
    expect(extractProvince('浙江金华义乌市')).toBe('浙江省');
    expect(extractProvince('上海 浦东新区')).toBe('上海市');
    expect(extractProvince('广西南宁市')).toBe('广西壮族自治区');
    expect(extractProvince('内蒙古呼和浩特')).toBe('内蒙古自治区');
    expect(extractProvince('黑龙江哈尔滨')).toBe('黑龙江省');
  });

  it('乱写的地址返回「未知」，不抛错', () => {
    expect(extractProvince('火星基地')).toBe('未知');
    expect(extractProvince('')).toBe('未知');
  });
});
