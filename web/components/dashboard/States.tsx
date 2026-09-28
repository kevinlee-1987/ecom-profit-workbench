import type { ReactNode } from 'react';

/** 看板的通用状态（006 contracts/pages.md 第 4 节） */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-600">
      <p className="font-medium text-gray-800">{title}</p>
      {children && <div className="mt-2">{children}</div>}
    </div>
  );
}

export function NotFoundState() {
  return (
    <EmptyState title="店铺不存在或无权查看">
      <a href="/dashboard/breakeven?stores=all" className="text-blue-700 underline">
        查看全部店铺
      </a>
    </EmptyState>
  );
}

export function ErrorState({ code, message }: { code: string; message?: string }) {
  return (
    <EmptyState title="加载失败，请刷新重试">
      <p className="text-xs text-gray-400">
        {message ? `${message}（错误编号 ${code}）` : `错误编号 ${code}`}
      </p>
    </EmptyState>
  );
}

export function Card({ title, extra, children }: { title?: ReactNode; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-xs">
      {(title || extra) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="font-semibold text-gray-900">{title}</h2>}
          {extra}
        </div>
      )}
      {children}
    </section>
  );
}

/** 表格外层：窄屏时横向滚动 */
export function TableWrap({ children }: { children: ReactNode }) {
  return <div className="-mx-4 overflow-x-auto px-4">{children}</div>;
}

export const th = 'whitespace-nowrap bg-gray-50 px-2 py-2 text-left text-xs font-medium text-gray-500 first:rounded-l-md last:rounded-r-md';
export const td = 'whitespace-nowrap px-2 py-2.5';
export const tdNum = 'whitespace-nowrap px-2 py-2.5 text-right tabular-nums';
/** 次要列：手机（< 768px）上隐藏，只保留关键列（006 research R14） */
export const wide = 'hidden md:table-cell';

/** 指标卡：标题、主数字、可选的补充说明；tone 为 loss 时主数字标红 */
export function Kpi({ title, hint, sub, tone, children }: { title: string; hint?: string; sub?: ReactNode; tone?: 'loss'; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3 shadow-xs sm:p-4">
      <p className="text-xs text-gray-500" title={hint}>
        {title}
        {hint && <span className="ml-1 cursor-help">ⓘ</span>}
      </p>
      <p className={`mt-1 text-lg font-semibold tabular-nums tracking-tight sm:text-2xl ${tone === 'loss' ? 'text-red-600' : 'text-gray-900'}`}>{children}</p>
      {sub && <p className="mt-1 text-xs text-gray-500">{sub}</p>}
    </div>
  );
}
