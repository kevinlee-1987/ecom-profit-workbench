/**
 * 生成 readers 测试用的 fixture 文件（内容全部虚构）。修改后运行：
 *   npx tsx tests/fixtures/ingest/generate.ts
 * 或 node --experimental-strip-types tests/fixtures/ingest/generate.ts
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import iconv from 'iconv-lite';

const dir = import.meta.dirname;
const lines = ['订单编号,商品编号,金额(元),数量,下单时间,备注', 'A1,P1,"1,234.50",2,2026-09-19 10:00:00,中文备注', 'A2,P2,12.30,1,2026-09-19 11:00:00,'];

writeFileSync(join(dir, 'utf8-bom.csv'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lines.join('\r\n'), 'utf8')]));
writeFileSync(join(dir, 'gbk.csv'), iconv.encode(lines.join('\r\n'), 'gbk'));
writeFileSync(join(dir, 'preamble.csv'), ['导出时间：2026-09-20 08:00:00', '说明：仅供测试', '', ...lines].join('\n'), 'utf8');
// 以 zip 文件头开头但内容损坏的「xlsx」
writeFileSync(join(dir, 'corrupt.xlsx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not really a zip file')]));

const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet('订单');
ws.addRow(['导出时间：2026-09-20 08:00:00']);
ws.addRow(['订单编号', '商品编号', '金额(元)', '数量', '下单时间', '备注']);
ws.addRow(['A1', 'P1', 1234.5, 2, '2026-09-19 10:00:00', { richText: [{ text: '富文本' }, { text: '备注' }] }]);
ws.addRow([]);
ws.addRow(['A2', 'P2', '12.30', 1, '2026-09-19 11:00:00', '']);
wb.addWorksheet('第二个工作表').addRow(['不应读取']);
await wb.xlsx.writeFile(join(dir, 'sample.xlsx'));

console.log('fixtures generated');
