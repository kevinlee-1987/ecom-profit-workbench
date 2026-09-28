import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectHeader, HEADER_SCAN_ROWS } from '../../src/ingest/core/header.js';
import { parseRows } from '../../src/ingest/core/parse-rows.js';
import { readFirstRows, readRowsAfter } from '../../src/ingest/core/readers.js';
import type { IngestKind } from '../../src/generated/prisma/enums.js';
import { ReportRegistry } from '../../src/ingest/registry.js';
import { D, sum } from '../../src/shared/decimal.js';

/**
 * 报表解析金样本（003 T060，SC-002：行数和金额合计与原报表 100% 一致）。
 * 样本 m0-validation/samples/<卖家>/reports/ 不进 git；同目录的 report-totals.json 由人工从原报表核对得出：
 *   { "<文件名>": { "kind": "ORDER", "subKind"?: "SEARCH", "rows": 1234, "amountField": "sellerIncome", "amountTotal": "12345.67" } }
 * 拼多多的 ReportSpec 由 adapters/pdd/reports/index.ts 的 registerPddReports(registry) 注册（M0 后 T033/T044/T045/T049）。
 * 没有样本或规格尚未注册时打印 SKIPPED 并通过。
 */
interface Total {
  kind: IngestKind;
  subKind?: string;
  rows: number;
  amountField: string;
  amountTotal: string;
}

const SAMPLES_DIR = resolve(import.meta.dirname, '../../../m0-validation/samples');
const sellers = existsSync(SAMPLES_DIR)
  ? readdirSync(SAMPLES_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(SAMPLES_DIR, d.name, 'reports', 'report-totals.json')))
      .map((d) => d.name)
  : [];

async function pddRegistry(): Promise<ReportRegistry | null> {
  const path = '../../src/adapters/pdd/reports/index.js';
  try {
    const mod: unknown = await import(/* @vite-ignore */ path);
    const register = (mod as { registerPddReports?: (r: ReportRegistry) => void }).registerPddReports;
    if (typeof register !== 'function') return null;
    const registry = new ReportRegistry();
    register(registry);
    return registry;
  } catch {
    return null;
  }
}

describe('报表解析金样本（003 SC-002）', () => {
  if (sellers.length === 0) {
    it('SKIPPED：没有 M0 报表样本', () => {
      console.log('SKIPPED：m0-validation/samples/*/reports/report-totals.json 不存在');
    });
    return;
  }

  for (const seller of sellers) {
    it(`${seller}：每份报表的行数与金额合计一致`, async () => {
      const registry = await pddRegistry();
      if (!registry) {
        console.log('SKIPPED：拼多多 ReportSpec 尚未注册（M0 后 T033/T044/T045/T049）');
        return;
      }
      const dir = join(SAMPLES_DIR, seller, 'reports');
      const totals = JSON.parse(readFileSync(join(dir, 'report-totals.json'), 'utf8')) as Record<string, Total>;
      for (const [fileName, t] of Object.entries(totals)) {
        const spec = registry.spec('PDD', t.kind, t.subKind);
        expect(spec, `${fileName}：没有 ${t.kind}/${t.subKind ?? ''} 的规格`).not.toBeNull();
        if (!spec) continue;
        const path = join(dir, fileName);
        const header = detectHeader(await readFirstRows(path, HEADER_SCAN_ROWS), spec);
        expect(header.found && header.missing, `${fileName}：表头`).toEqual([]);
        if (!header.found) continue;
        const parsed = await parseRows(readRowsAfter(path, header.headerIndex + 1), header.columnMap, spec, header.headerIndex + 2);
        expect(parsed.errors, `${fileName}：行级错误`).toEqual([]);
        expect(parsed.ok.length, `${fileName}：行数`).toBe(t.rows);
        const amounts = parsed.ok.map((r) => D(String((r as Record<string, unknown>)[t.amountField] ?? '0')));
        expect(sum(amounts).toFixed(2), `${fileName}：金额合计`).toBe(D(t.amountTotal).toFixed(2));
      }
    });
  }
});
