import type { PageContext } from '../../lib/dashboard/page-context.js';
import { ErrorState, NotFoundState } from './States.js';

/** 看板页面在鉴权阶段就失败时的显示（404 店铺不存在、其他已知错误） */
export function PageState({ pc }: { pc: Exclude<PageContext, { state: 'ok' }> }) {
  return pc.state === 'notFound' ? <NotFoundState /> : <ErrorState code={pc.code} message={pc.message} />;
}
