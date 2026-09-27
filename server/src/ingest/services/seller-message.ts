import type { IngestKind, IngestStatus } from '../../generated/prisma/enums.js';

/**
 * 给卖家看的中文说明（003 contracts/http-api.md 的对照表，SC-007）。插件面板和看板的同步状态都用它。
 */
const KIND_NAMES: Record<IngestKind, string> = {
  ORDER: '订单报表',
  BILL: '资金明细',
  PROMO: '推广报表',
  PRODUCT: '商品数据',
};
const SUB_KIND_NAMES: Record<string, string> = {
  FUND_DETAIL: '资金明细',
  RECONCILIATION: '对账单',
  FULL_SITE: '全站推广报表',
  SEARCH: '搜索推广报表',
  SCENE: '场景推广报表',
};

export type FailureCode = 'PII_DETECTED' | 'STORE_MISMATCH' | 'MISSING_COLUMNS' | 'ROW_ERROR_RATE' | 'UNREADABLE' | 'INTERNAL';

export function reportName(kind: IngestKind, subKind?: string | null): string {
  return (subKind && SUB_KIND_NAMES[subKind]) || KIND_NAMES[kind];
}

const n = (x: number) => x.toLocaleString('en-US');

export function sellerMessage(b: {
  kind: IngestKind;
  subKind?: string | null;
  status: IngestStatus;
  okCount: number;
  errorCount: number;
  failure?: unknown;
}): string {
  const name = reportName(b.kind, b.subKind);
  const code = (b.failure as { code?: FailureCode } | null | undefined)?.code;
  switch (b.status) {
    case 'SUCCEEDED':
      return `${name}同步成功 ${n(b.okCount)} 条`;
    case 'PARTIAL':
      return `${name}同步成功 ${n(b.okCount)} 条，${n(b.errorCount)} 条数据异常已跳过`;
    case 'DUPLICATE':
      return `${name}与已同步的文件相同，已跳过`;
    case 'REJECTED_QUOTA':
      return '同步次数超出套餐额度，请稍后再试';
    case 'RECEIVED':
    case 'SCANNING':
    case 'PARSING':
      return `${name}正在处理`;
    case 'REJECTED_PII':
      return '上传包含买家个人信息，已拒收，请更新插件';
    case 'REJECTED_STORE_MISMATCH':
      return '报表不属于当前店铺，已拒收';
    case 'UNREADABLE':
      return '文件无法读取，请重新同步';
    case 'FORMAT_MISMATCH':
      return code === 'ROW_ERROR_RATE'
        ? `${name}异常数据过多，已暂停入库，我们会尽快处理`
        : `${name}格式已变化，正在适配，请稍后`;
    case 'FAILED':
      return '处理失败，系统会自动重试';
  }
}
