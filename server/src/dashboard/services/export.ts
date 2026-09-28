import ExcelJS from 'exceljs';
import { products } from '../../profit/services/profit-query.service.js';
import { D } from '../../shared/decimal.js';
import { HttpError } from '../../shared/http-error.js';
import { queryOpts, type DashboardContext, type DashboardDeps } from '../access.js';
import { getBreakevenView } from './breakeven-view.js';
import { getOverviewView } from './overview-view.js';
import { platformLabelOf } from '../platform-labels.js';

/**
 * 看板导出 Excel（006 T020、research R11）：与页面同一套筛选条件和查询服务，同步生成、直接下载，不落盘。
 * 单元格写入按展示规则取整后的数值：金额 2 位、ROI 2 位、比率为百分数 1 位；超过 20,000 行返回 413。
 */
export const EXPORT_MAX_ROWS = 20_000;

export class ExportTooLargeError extends HttpError {
  constructor() {
    super(413, 'EXPORT_TOO_LARGE', `导出超过 ${EXPORT_MAX_ROWS} 行，请缩小日期或店铺范围`);
  }
}

export type CellKind = 'text' | 'money' | 'roi' | 'pct' | 'int';
export interface SheetSpec {
  name: string;
  columns: Array<{ header: string; key: string; kind: CellKind }>;
  rows: Array<Record<string, string | number | boolean | null>>;
}

function cell(kind: CellKind, v: string | number | boolean | null): string | number | null {
  if (v === null || v === '') return null;
  if (typeof v === 'boolean') return v ? '是' : '否';
  switch (kind) {
    case 'money':
    case 'roi':
      return D(v).toDecimalPlaces(2).toNumber();
    case 'pct':
      return D(v).toDecimalPlaces(3).toNumber();
    case 'int':
      return D(v).toNumber();
    default:
      return String(v);
  }
}

const FORMATS: Record<CellKind, string | undefined> = { money: '#,##0.00', roi: '0.00', pct: '0.0%', int: '0', text: undefined };

export async function buildWorkbook(sheets: readonly SheetSpec[]): Promise<Buffer> {
  const total = sheets.reduce((n, s) => n + s.rows.length, 0);
  if (total > EXPORT_MAX_ROWS) throw new ExportTooLargeError();
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.columns = s.columns.map((c) => ({ header: c.header, key: c.key, width: Math.max(10, c.header.length * 2 + 2), ...(FORMATS[c.kind] ? { style: { numFmt: FORMATS[c.kind] as string } } : {}) }));
    for (const r of s.rows) ws.addRow(Object.fromEntries(s.columns.map((c) => [c.key, cell(c.kind, r[c.key] ?? null)])));
    ws.getRow(1).font = { bold: true };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

interface ExportView {
  title: string;
  sheets(deps: DashboardDeps, ctx: DashboardContext): Promise<SheetSpec[]>;
}

const FEE_KINDS: Record<string, string> = {
  INCOME: '成交收入', GOODS_COST: '商品成本', TECH_SERVICE: '技术服务费', COMMISSION: '佣金', SHIPPING_INSURANCE: '运费险', WAYBILL: '面单',
  PACKAGING: '包材赠品', PROMO: '推广费', REFUND_LOSS_EST: '预估退款损失', REFUND_REVERSAL: '退款冲回', OTHER: '其他',
};
const VERDICTS: Record<string, string> = { PROFIT: '盈利', NEAR_BREAKEVEN: '接近保本', LOSS: '亏钱', NO_SPEND: '无花费', SPEND_NO_SALES: '有花费无成交（全亏）', UNKNOWN: '无法判断（成本缺失）' };

/** 各看板在这里登记导出内容（US1 loss-plans、US2 overview、US4 products） */
export const EXPORT_VIEWS: Record<string, ExportView> = {
  'loss-plans': {
    title: '亏钱计划',
    async sheets(deps, ctx) {
      const v = await getBreakevenView(deps, ctx);
      return [
        {
          name: '亏钱计划',
          columns: [
            { header: '店铺', key: 'storeName', kind: 'text' },
            { header: '平台', key: 'platformLabel', kind: 'text' },
            { header: '计划名称', key: 'planName', kind: 'text' },
            { header: '类型', key: 'planType', kind: 'text' },
            { header: '花费', key: 'spend', kind: 'money' },
            { header: '成交额', key: 'gmv', kind: 'money' },
            { header: '实际ROI', key: 'actualRoi', kind: 'roi' },
            { header: '保本ROI', key: 'breakevenRoi', kind: 'roi' },
            { header: '估算亏损', key: 'estimatedLoss', kind: 'money' },
            { header: '每100元亏损', key: 'lossPer100', kind: 'money' },
            { header: '建议最低目标ROI', key: 'suggestedMinRoi', kind: 'roi' },
            { header: '标记', key: 'verdict', kind: 'text' },
          ],
          rows: v.lossPlans.map((p) => ({ ...p, verdict: p.lossWithoutPromo ? '不推广也亏损' : (VERDICTS[p.verdict] ?? p.verdict), productDetail: null, realtime: null })),
        },
      ];
    },
  },
  overview: {
    title: '利润总览',
    async sheets(deps, ctx) {
      const v = await getOverviewView(deps, ctx);
      return [
        {
          name: '明细',
          columns: [
            { header: '日期', key: 'bucket', kind: 'text' },
            { header: '销售额', key: 'income', kind: 'money' },
            { header: '综合利润', key: 'combinedProfit', kind: 'money' },
            { header: '预估利润', key: 'estimatedProfit', kind: 'money' },
            { header: '实际利润', key: 'actualProfit', kind: 'money' },
            { header: '已结算占比', key: 'settledIncomeRatio', kind: 'pct' },
          ],
          rows: v.series.map(({ byFeeKind: _b, ...r }) => r),
        },
        {
          name: '合计',
          columns: [
            { header: '费用项', key: 'kind', kind: 'text' },
            { header: '预估', key: 'estimated', kind: 'money' },
            { header: '实际', key: 'actual', kind: 'money' },
            { header: '综合', key: 'combined', kind: 'money' },
          ],
          rows: [
            ...Object.entries(v.totals.byFeeKind).map(([k, x]) => ({ kind: FEE_KINDS[k] ?? k, ...x })),
            { kind: '利润合计', estimated: v.totals.estimatedProfit, actual: v.totals.actualProfit, combined: v.totals.combinedProfit },
          ],
        },
      ];
    },
  },
  products: {
    title: 'SKU利润排行',
    async sheets(deps, ctx) {
      const f = ctx.filter;
      const sort = f.sort === 'margin' ? 'margin' : f.sort === 'income' ? 'income' : 'combinedProfit';
      const names = new Map(ctx.scope.stores.map((s) => [s.id, s.name]));
      const platformLabels = new Map(ctx.scope.stores.map((s) => [s.id, platformLabelOf(s)]));
      const r = await products(deps, ctx.tenantScope, { storeIds: ctx.scope.storeIds, from: f.from, to: f.to, dateBasis: f.basis, sort, order: f.order, ...(f.q ? { q: f.q } : {}) }, queryOpts(ctx), 'all');
      const rows: SheetSpec['rows'] = [...r.items, ...r.costMissingItems].map((x) => ({
        storeName: names.get(x.storeId) ?? '', platformLabel: platformLabels.get(x.storeId) ?? '', productId: x.productId, productName: x.productName, income: x.income, combinedProfit: x.combinedProfit,
        estimatedProfit: x.estimatedProfit, actualProfit: x.actualProfit, margin: x.margin, isLoss: x.isLoss, costMissing: x.costMissing,
      }));
      return [
        {
          name: 'SKU利润排行',
          columns: [
            { header: '店铺', key: 'storeName', kind: 'text' },
            { header: '平台', key: 'platformLabel', kind: 'text' },
            { header: '商品ID', key: 'productId', kind: 'text' },
            { header: '商品名称', key: 'productName', kind: 'text' },
            { header: '销售额', key: 'income', kind: 'money' },
            { header: '综合利润', key: 'combinedProfit', kind: 'money' },
            { header: '预估利润', key: 'estimatedProfit', kind: 'money' },
            { header: '实际利润', key: 'actualProfit', kind: 'money' },
            { header: '利润率', key: 'margin', kind: 'pct' },
            { header: '是否亏损', key: 'isLoss', kind: 'text' },
            { header: '是否成本缺失', key: 'costMissing', kind: 'text' },
          ],
          rows,
        },
      ];
    },
  },
};

/** 文件名：{看板名}_{店铺名或"全部店铺"}_{from}_{to}.xlsx */
export function exportFileName(title: string, ctx: DashboardContext): string {
  const all = ctx.scope.storeIds.length === ctx.scope.stores.length;
  const store = all ? '全部店铺' : ctx.scope.stores.filter((s) => ctx.scope.storeIds.includes(s.id)).map((s) => s.name).join('、');
  return `${title}_${store}_${ctx.filter.from}_${ctx.filter.to}.xlsx`;
}

export async function exportView(deps: DashboardDeps, ctx: DashboardContext, view: string): Promise<{ fileName: string; body: Buffer }> {
  const spec = EXPORT_VIEWS[view];
  if (!spec) throw new HttpError(400, 'VALIDATION', 'view 必须是 overview、products 或 loss-plans');
  return { fileName: exportFileName(spec.title, ctx), body: await buildWorkbook(await spec.sheets(deps, ctx)) };
}
