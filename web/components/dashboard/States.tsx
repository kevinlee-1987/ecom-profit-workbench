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
    <section className="rounded-lg border border-gray-200 bg-white p-4">
      {(title || extra) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="font-medium">{title}</h2>}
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

export const th = 'whitespace-nowrap px-2 py-2 text-left font-normal text-gray-500';
export const td = 'whitespace-nowrap px-2 py-2';
export const tdNum = 'whitespace-nowrap px-2 py-2 text-right';
