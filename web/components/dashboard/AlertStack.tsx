import type { AlertSet } from '@pdd-profit/server/dashboard/types.js';
import { D, fmtPct } from '@pdd-profit/server/shared/decimal.js';
import type { ReactNode } from 'react';
import { REPORT_KIND_LABEL } from '../../lib/dashboard/labels.js';
import { Money } from './Num.js';

/**
 * 提示区（006 T038、contracts/pages.md 第 3 节）。顺序：重算中 → 同步超时 → 已暂停同步 → 首次同步中 → 面单包材未设置 → 成本覆盖率不足 → 范围被截取。
 * 同类提示按店铺合并成一条，可展开看各店详情；入口按权限显示（FR-022）。
 */
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '从未成功');
const names = (list: Array<{ storeName: string }>) => list.map((s) => s.storeName).join('、');

function failureText(f: unknown): string {
  if (!f || typeof f !== 'object') return '无';
  const o = f as Record<string, unknown>;
  const v = o['message'] ?? o['errorCode'] ?? o['code'];
  return typeof v === 'string' ? v : '未知';
}

/** 一条提示占一行：左侧色条标明严重程度，文字用深色保证可读 */
function Alert({ tone, children, detail }: { tone: 'info' | 'warn' | 'danger'; children: ReactNode; detail?: ReactNode }) {
  const bar = { info: 'bg-blue-400', warn: 'bg-amber-400', danger: 'bg-red-500' }[tone];
  const text = tone === 'danger' ? 'text-red-800' : 'text-gray-800';
  return (
    <div className={`flex gap-3 px-3 py-2 text-sm ${text}`}>
      <span className={`mt-0.5 w-1 shrink-0 self-stretch rounded-full ${bar}`} aria-hidden />
      <div className="min-w-0 flex-1 [&_a]:font-medium [&_a]:text-blue-700 [&_a]:underline-offset-2 [&_a:hover]:underline">
        {detail ? (
          <details>
            <summary className="cursor-pointer">{children}</summary>
            <div className="mt-2 text-gray-700">{detail}</div>
          </details>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

export function AlertStack({ alerts, clampedFrom, visibleDays }: { alerts: AlertSet; clampedFrom: boolean; visibleDays: number | null }) {
  const s = alerts.stores;
  const rebuilding = s.filter((x) => x.rebuilding);
  const stale = s.filter((x) => x.syncStale.length > 0);
  const paused = s.filter((x) => x.syncPaused);
  const first = s.filter((x) => x.firstSyncPending);
  const noFee = s.filter((x) => x.sellerFeeMissing);
  const cov = alerts.costCoverage;
  const can = alerts.canWrite;
  const out: ReactNode[] = [];

  if (rebuilding.length) out.push(<Alert key="rb" tone="info">{names(rebuilding)} 正在重算利润，当前显示的是重算前的结果</Alert>);
  if (stale.length)
    out.push(
      <Alert
        key="stale"
        tone="danger"
        detail={
          <ul className="list-disc space-y-1 pl-5">
            {stale.flatMap((x) =>
              x.syncStale.map((k) => (
                <li key={`${x.storeId}-${k.kind}`}>
                  {x.storeName} 的{REPORT_KIND_LABEL[k.kind]}数据已超过 24 小时未同步（上次成功：{time(k.lastSuccessAt)}；最近一次失败：{failureText(k.lastFailure)}）
                </li>
              )),
            )}
          </ul>
        }
      >
        {names(stale)} 有数据超过 24 小时未同步。请检查插件是否在运行、拼多多后台是否仍在登录状态。
        <a href="/extension/connect" className="ml-2">
          插件使用说明
        </a>
      </Alert>,
    );
  if (paused.length)
    out.push(
      <Alert key="paused" tone="warn">
        {names(paused)} 已暂停同步（套餐店铺数超出上限），显示的是暂停前的数据
        {can.plan && (
          <a href="/settings/plan" className="ml-2">
            去套餐页选择
          </a>
        )}
      </Alert>,
    );
  if (first.length) out.push(<Alert key="first" tone="info">{names(first)} 正在进行首次同步，通常需要 1–2 小时</Alert>);
  if (noFee.length)
    out.push(
      <Alert key="fee" tone="warn">
        {s.length > 1 ? `${names(noFee)}：` : ''}面单、包材未设置，利润偏高
        {can.sellerFee ? (
          <a href="/settings/seller-fee" className="ml-2">
            去设置
          </a>
        ) : (
          <span className="ml-2">请联系管理员设置</span>
        )}
      </Alert>,
    );
  if (cov.belowThreshold && cov.ratio)
    out.push(
      <Alert
        key="cov"
        tone="warn"
        detail={
          <table className="text-xs">
            <tbody>
              {cov.missingProducts.map((m) => (
                <tr key={`${m.storeId}-${m.skuId}`}>
                  <td className="pr-3">{m.productName ?? m.productId}</td>
                  <td className="pr-3 text-gray-500">{m.merchantCode ?? m.skuId}</td>
                  <td className="pr-3">{m.orderCount} 单</td>
                  <td>
                    <Money v={m.income} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        }
      >
        成本覆盖率 {fmtPct(D(cov.ratio))}，缺失成本的订单未计入利润
        {can.cost ? (
          <a href="/costs/missing" className="ml-2">
            去补录成本
          </a>
        ) : (
          <span className="ml-2">请联系管理员补录</span>
        )}
      </Alert>,
    );
  if (clampedFrom)
    out.push(
      <Alert key="clamp" tone="info">
        当前套餐可查看最近 {visibleDays ?? ''} 天的数据，升级后可查看更早数据
        <a href="/settings/plan" className="ml-2">
          套餐说明
        </a>
      </Alert>,
    );
  return out.length ? <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">{out}</div> : null;
}
