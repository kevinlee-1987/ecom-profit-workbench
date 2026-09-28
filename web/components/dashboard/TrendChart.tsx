'use client';

import { D, fmtMoney } from '@pdd-profit/server/shared/decimal.js';
import { useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/**
 * 利润总览趋势图（006 T032、research R12）：柱状为销售额（左轴）、折线为综合利润（右轴，利润通常远小于销售额，共用一个轴时看不出起伏），可切换显示预估、实际两条线。
 * 只在计算坐标时把字符串转成 Number（本文件是看板里唯一允许的地方）；坐标轴刻度和提示框仍用 fmtMoney 格式化。
 */
export interface TrendPoint {
  bucket: string;
  income: string;
  combinedProfit: string;
  estimatedProfit: string;
  actualProfit: string;
}

const money = (v: unknown) => (typeof v === 'number' ? fmtMoney(D(v)) : String(v));
/** 坐标轴刻度：不带小数，一万及以上用「万」 */
const tick = (v: unknown) => {
  if (typeof v !== 'number') return String(v);
  const d = D(v);
  return d.abs().gte(10_000) ? `${d.div(10_000).toFixed(1).replace(/\.0$/, '')}万` : d.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
};

export function TrendChart({ data }: { data: TrendPoint[] }) {
  const [both, setBoth] = useState(false);
  const rows = data.map((d) => ({ bucket: d.bucket, income: Number(d.income), combined: Number(d.combinedProfit), estimated: Number(d.estimatedProfit), actual: Number(d.actualProfit) }));
  return (
    <div>
      <label className="mb-2 flex items-center gap-2 text-sm text-gray-600">
        <input type="checkbox" checked={both} onChange={(e) => setBoth(e.target.checked)} />
        显示预估、实际两条线
      </label>
      <div className="h-72 w-full">
        <ResponsiveContainer>
          <ComposedChart data={rows} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="#f1f5f9" vertical={false} />
            <XAxis dataKey="bucket" tick={{ fontSize: 12, fill: '#6b7280' }} tickLine={false} axisLine={{ stroke: '#e5e7eb' }} minTickGap={16} />
            <YAxis yAxisId="income" tickFormatter={tick} tick={{ fontSize: 12, fill: '#9ca3af' }} tickLine={false} axisLine={false} width={56} />
            <YAxis yAxisId="profit" orientation="right" tickFormatter={tick} tick={{ fontSize: 12, fill: '#1d4ed8' }} tickLine={false} axisLine={false} width={56} />
            <Tooltip formatter={(v, name) => [money(v), name]} />
            <Legend wrapperStyle={{ fontSize: 12 }} formatter={(v) => <span style={{ color: '#4b5563' }}>{v}</span>} />
            <ReferenceLine yAxisId="profit" y={0} stroke="#fca5a5" strokeDasharray="3 3" />
            <Bar yAxisId="income" dataKey="income" name="销售额（左轴）" fill="#e2e8f0" radius={[3, 3, 0, 0]} />
            <Line yAxisId="profit" dataKey="combined" name="综合利润（右轴）" stroke="#1d4ed8" strokeWidth={2} dot={false} />
            {both && <Line yAxisId="profit" dataKey="estimated" name="预估利润" stroke="#7c3aed" dot={false} strokeDasharray="4 2" />}
            {both && <Line yAxisId="profit" dataKey="actual" name="实际利润" stroke="#16a34a" dot={false} strokeDasharray="4 2" />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
