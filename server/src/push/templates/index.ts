import type { OpsAlert } from '../../shared/alert.js';
import { D, fmtMoney, fmtPct } from '../../shared/decimal.js';
import { truncateMarkdown } from './truncate.js';

/**
 * 推送消息模板（007 T014、contracts/push-and-jobs.md 第 2 节），markdown，按 UTF-8 不超过 4,096 字节。
 * 数字全部用 005 的格式化函数；链接需要登录。
 */
const money = (v: string) => `${fmtMoney(D(v))} 元`;
const pct = (v: string | null) => (v === null ? '—' : fmtPct(D(v)));
const bj = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

export interface ReportMessageInput {
  trigger: 'MANUAL' | 'WEEKLY_AUTO';
  storeLabel: string;
  period: { from: string; to: string; hasCompare: boolean };
  summary: string;
  issues: Array<{ severity: string; title: string; explanation: string }>;
  template: boolean;
  url: string;
}

const firstSentence = (s: string) => (/^[^。！？!?；;]*[。！？!?；;]?/.exec(s)?.[0] ?? s).trim();

export function reportMessage(m: ReportMessageInput): string {
  const top = [...m.issues.filter((i) => i.severity === 'HIGH'), ...m.issues.filter((i) => i.severity === 'MEDIUM')].slice(0, 3);
  const lines = [
    `**${m.trigger === 'WEEKLY_AUTO' ? '每周自动体检' : 'AI 体检'}：${m.storeLabel}${m.template ? '（模板生成）' : ''}**`,
    `> 统计期 ${m.period.from}～${m.period.to}${m.period.hasCompare ? '，对比上期' : ''}`,
    m.summary,
    ...(top.length ? ['**需要优先处理**', ...top.map((i, n) => `${n + 1}. ${i.title}：${firstSentence(i.explanation)}`)] : []),
  ];
  return truncateMarkdown(lines.join('\n'), `[查看完整报告](${m.url})`);
}

export interface DailyMessageInput {
  date: string;
  incomplete: string | null;
  income: string;
  combinedProfit: string;
  margin: string | null;
  lossPlanCount: number;
  estimatedLoss: string;
  todos: string[];
  stores: Array<{ name: string; income: string; combinedProfit: string }>;
  url: string;
}

export function dailyMessage(m: DailyMessageInput): string {
  const lines = [
    `**昨日经营摘要 ${m.date}**`,
    ...(m.incomplete ? [`数据可能不完整：${m.incomplete}`] : []),
    `销售额 ${money(m.income)}｜综合利润 ${money(m.combinedProfit)}（利润率 ${pct(m.margin)}）`,
    `亏钱计划 ${m.lossPlanCount} 个，估算亏损 ${money(m.estimatedLoss)}`,
    ...(m.todos.length ? [`待处理：${m.todos.join('；')}`] : []),
    ...(m.stores.length > 1 ? m.stores.map((s, i) => `${i + 1}. ${s.name}：销售额 ${money(s.income)}，综合利润 ${money(s.combinedProfit)}`) : []),
  ];
  return truncateMarkdown(lines.join('\n'), `[打开看板](${m.url})`);
}

export const noticeTransfer = (name: string, atIso: string) => `店铺 ${name} 已被转移到其他账号（${bj(atIso)}）。如非本人操作，请联系客服。`;
export const noticeQuota = (what: '体检' | '同步', used: number, limit: number, resetAt: string) => `本月${what}额度已使用 ${used}/${limit}，${resetAt} 重置。`;
export const noticeSyncPaused = (names: string[]) => `套餐变更后，${names.length} 家店已暂停同步：${names.join('、')}。请在设置中选择保留的店铺或升级套餐。`;
/** platformLabel：店铺所在平台的显示名（009：拼多多、淘宝、天猫），提示登录哪个后台 */
export const noticeSyncStale = (store: string, kindLabel: string, lastSuccessIso: string | null, platformLabel: string) =>
  `${store} 的${kindLabel}已超过 24 小时未同步（上次成功：${lastSuccessIso ? bj(lastSuccessIso) : '从未成功'}）。请检查插件和${platformLabel}后台登录状态。`;
export const TEST_MESSAGE = '企业微信推送已连通。之后的体检报告、每日摘要和提醒会发到这个群。';

/** 运营告警（不写 PushMessage，不含任何卖家经营数据） */
export function opsAlertMessage(a: OpsAlert): string {
  return [a.reportKind ? `**[${a.code}] ${a.reportKind}**` : `**[${a.code}]**`, `字段：${a.fields?.join('、') || '—'}｜受影响店铺 ${a.storeCount} 家｜累计 ${a.count} 次`, `首次 ${bj(a.firstAt)}，最近 ${bj(a.lastAt)}`].join('\n');
}
