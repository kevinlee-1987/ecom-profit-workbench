'use client';

import { D, fmtMoney } from '@pdd-profit/server/shared/decimal.js';
import { useState } from 'react';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/**
 * 利润总览趋势图（006 T032、research R12）：柱状为销售额、折线为综合利润，可切换显示预估、实际两条线。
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

export function TrendChart({ data }: { data: TrendPoint[] }) {
  const [both, setBoth] = useState(false);
  const rows = data.map((d) => ({ bucket: d.bucket, income: Number(d.income), combined: Number(d.combinedProfit), estimated: Number(d.estimatedProfit), actual: Number(d.actualProfit) }));
  return (
    <div>
      <label className="mb-2 flex items-center gap-2 text-sm text-gray-600">
        <input type="checkbox" checked={both} onChange={(e) => setBoth(e.target.checked)} />
        显示预估、实际两条线
      </label>
      <div className="h-64 w-full">
        <ResponsiveContainer>
          <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
            <CartesianGrid stroke="#eee" vertical={false} />
            <XAxis dataKey="bucket" tick={{ fontSize: 12 }} />
            <YAxis tickFormatter={money} tick={{ fontSize: 12 }} width={80} />
            <Tooltip formatter={(v, name) => [money(v), name]} />
            <Bar dataKey="income" name="销售额" fill="#cbd5e1" />
            <Line dataKey="combined" name="综合利润" stroke="#111827" strokeWidth={2} dot={false} />
            {both && <Line dataKey="estimated" name="预估利润" stroke="#2563eb" dot={false} strokeDasharray="4 2" />}
            {both && <Line dataKey="actual" name="实际利润" stroke="#16a34a" dot={false} strokeDasharray="4 2" />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
