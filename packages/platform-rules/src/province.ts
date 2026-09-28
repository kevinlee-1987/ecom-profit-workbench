/**
 * 从地址中提取省级行政区（002 contracts/pdd-rules.md 约束 2；009 起所有平台共用）：插件在本地剥离详细地址前调用，只上传省份。
 * 34 个省级行政区，带或不带后缀、全称和简称都能识别；匹配不到时返回「未知」，不会抛错。
 */
const PROVINCES: ReadonlyArray<{ name: string; aliases: string[] }> = [
  { name: '北京市', aliases: ['北京'] },
  { name: '天津市', aliases: ['天津'] },
  { name: '上海市', aliases: ['上海'] },
  { name: '重庆市', aliases: ['重庆'] },
  { name: '河北省', aliases: ['河北'] },
  { name: '山西省', aliases: ['山西'] },
  { name: '辽宁省', aliases: ['辽宁'] },
  { name: '吉林省', aliases: ['吉林'] },
  { name: '黑龙江省', aliases: ['黑龙江'] },
  { name: '江苏省', aliases: ['江苏'] },
  { name: '浙江省', aliases: ['浙江'] },
  { name: '安徽省', aliases: ['安徽'] },
  { name: '福建省', aliases: ['福建'] },
  { name: '江西省', aliases: ['江西'] },
  { name: '山东省', aliases: ['山东'] },
  { name: '河南省', aliases: ['河南'] },
  { name: '湖北省', aliases: ['湖北'] },
  { name: '湖南省', aliases: ['湖南'] },
  { name: '广东省', aliases: ['广东'] },
  { name: '海南省', aliases: ['海南'] },
  { name: '四川省', aliases: ['四川'] },
  { name: '贵州省', aliases: ['贵州'] },
  { name: '云南省', aliases: ['云南'] },
  { name: '陕西省', aliases: ['陕西'] },
  { name: '甘肃省', aliases: ['甘肃'] },
  { name: '青海省', aliases: ['青海'] },
  { name: '台湾省', aliases: ['台湾'] },
  { name: '内蒙古自治区', aliases: ['内蒙古'] },
  { name: '广西壮族自治区', aliases: ['广西'] },
  { name: '西藏自治区', aliases: ['西藏'] },
  { name: '宁夏回族自治区', aliases: ['宁夏'] },
  { name: '新疆维吾尔自治区', aliases: ['新疆'] },
  { name: '香港特别行政区', aliases: ['香港'] },
  { name: '澳门特别行政区', aliases: ['澳门'] },
];

export const UNKNOWN_PROVINCE = '未知';

export function extractProvince(address: string): string {
  const s = (address ?? '').replace(/\s/g, '');
  for (const p of PROVINCES) {
    if (s.startsWith(p.name) || p.aliases.some((a) => s.startsWith(a))) return p.name;
  }
  return UNKNOWN_PROVINCE;
}

export const PROVINCE_NAMES: readonly string[] = PROVINCES.map((p) => p.name);
