import { redirect } from 'next/navigation.js';

/** /dashboard → 保本 ROI（首页）；筛选条件由各看板从 Cookie 补全 */
export default function DashboardIndex() {
  redirect('/dashboard/breakeven');
}
