/**
 * 设置、成本等非看板页面共用的样式片段。
 * 表格：外层卡片可横向滚动，单元格不换行（窄屏时整表左右滑动，而不是把店名、按钮挤成竖排）。
 */
export const tableBox = 'overflow-x-auto rounded-lg border border-gray-200 bg-white shadow-xs';
export const tableCls = 'min-w-full text-sm [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap [&_th]:bg-gray-50';
export const emptyBox = 'rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-600';
